"""Boolean algebra engine built on PyEDA.

Conventions
-----------
* A function of n variables is a list `outputs` of length 2**n whose items are
  '0', '1' or '-' (don't care).
* Row index i uses textbook order: vars[0] is the most significant bit, so for
  f(A, B, C) row 5 = 101 means A=1, B=0, C=1, and minterm m5 = A B' C.
* A cube is a string of length n over '0', '1', '-'.
"""

import itertools
import re

from pyeda.boolalg import expr as E
from pyeda.inter import espresso_exprs, espresso_tts, expr2bdd, exprvar, truthtable

MAX_TABLE_VARS = 8          # truth table / K-map / exact minimization
PETRICK_LIMIT = 300         # partial products before switching to branch & bound


class BoolError(ValueError):
    pass


# ---------------------------------------------------------------------------
# Parser: accepts textbook, programming and PyEDA style input
# ---------------------------------------------------------------------------

OPS = {
    'EQ': {'<=>', '<->', '↔', '≡', '=='},
    'IMP': {'=>', '->', '→'},
    'OR': {'+', '|', '||', '∨', 'OR'},
    'NOR': {'NOR', '↓'},
    'XOR': {'^', '⊕', 'XOR', '!='},
    'XNOR': {'XNOR', '⊙'},
    'AND': {'*', '&', '&&', '·', '∧', '.', '⋅', '×', 'AND'},
    'NAND': {'NAND', '↑'},
    'NOT': {'~', '!', '¬', 'NOT'},
}
OP_LOOKUP = {sym: kind for kind, syms in OPS.items() for sym in syms}
WORD_OPS = {'AND', 'OR', 'NOT', 'XOR', 'XNOR', 'NAND', 'NOR'}
FUNCS = {
    'or': 'Or', 'and': 'And', 'xor': 'Xor', 'xnor': 'Xnor', 'nand': 'Nand',
    'nor': 'Nor', 'not': 'Not', 'equal': 'Equal', 'unequal': 'Unequal',
    'implies': 'Implies', 'ite': 'ITE', 'mux': 'ITE', 'onehot': 'OneHot',
    'onehot0': 'OneHot0', 'majority': 'Majority', 'maj': 'Majority',
}

TOKEN_RE = re.compile(
    r"\s*(?:"
    r"(?P<sym><=>|<->|==|!=|=>|->|&&|\|\||[()~!¬'’′+|∨*&·⋅×∧.^⊕↔≡→⊙↑↓,])"
    r"|(?P<word>[A-Za-z_][A-Za-z0-9_]*)"
    r"|(?P<num>\d+)"
    r")")


def tokenize(text, single_letter):
    toks = []
    pos = 0
    text = text.strip()

    def operand_ended():
        return toks and toks[-1][0] in ('id', 'const', 'rp', 'prime')

    while pos < len(text):
        m = TOKEN_RE.match(text, pos)
        if not m or m.end() == pos:
            raise BoolError(f"Unexpected character {text[pos]!r} at position {pos + 1}")
        pos = m.end()
        if m.group('sym'):
            s = m.group('sym')
            if s == '(':
                toks.append(('lp', s))
            elif s == ')':
                toks.append(('rp', s))
            elif s == ',':
                toks.append(('comma', s))
            elif s in ("'", '’', '′'):
                toks.append(('prime', s))
            else:
                toks.append(('op', OP_LOOKUP[s]))
        elif m.group('num'):
            n = m.group('num')
            if n not in ('0', '1'):
                raise BoolError(f"Only constants 0 and 1 are allowed, got {n}")
            toks.append(('const', int(n)))
        else:
            w = m.group('word')
            nxt = text[pos:].lstrip()[:1]
            if w.lower() in FUNCS and nxt == '(' and not operand_ended():
                toks.append(('func', FUNCS[w.lower()]))
            elif w.upper() in WORD_OPS:
                toks.append(('op', w.upper()))
            elif w.lower() in ('true', 'false'):
                toks.append(('const', int(w.lower() == 'true')))
            elif single_letter:
                parts = re.findall(r"[A-Za-z](?:_?\d+)?", w)
                if ''.join(parts) != w:
                    raise BoolError(
                        f"Cannot split {w!r} into single-letter variables "
                        "(turn off single-letter mode for multi-letter names)")
                toks.extend(('id', p) for p in parts)
            else:
                toks.append(('id', w))
    return toks


class Parser:
    def __init__(self, text, single_letter=True):
        if not text or not text.strip():
            raise BoolError("Enter an expression")
        self.toks = tokenize(text, single_letter)
        self.i = 0
        self.names = []          # variables in order of appearance

    def peek(self, kind=None, val=None):
        if self.i >= len(self.toks):
            return None
        t = self.toks[self.i]
        if kind and t[0] != kind:
            return None
        if val and t[1] not in (val if isinstance(val, (set, tuple)) else {val}):
            return None
        return t

    def take(self, kind, val=None, what=None):
        t = self.peek(kind, val)
        if not t:
            got = self.toks[self.i][1] if self.i < len(self.toks) else 'end of input'
            raise BoolError(f"Expected {what or val or kind}, got {got!r}")
        self.i += 1
        return t

    def parse(self):
        e = self.equiv()
        if self.i < len(self.toks):
            raise BoolError(f"Unexpected {self.toks[self.i][1]!r}")
        return e

    def equiv(self):
        x = self.impl()
        while self.peek('op', 'EQ'):
            self.i += 1
            x = E.Equal(x, self.impl(), simplify=False)
        return x

    def impl(self):
        x = self.or_()
        if self.peek('op', 'IMP'):
            self.i += 1
            return E.Implies(x, self.impl(), simplify=False)
        return x

    def or_(self):
        xs = [self.xor()]
        while True:
            t = self.peek('op', {'OR', 'NOR'})
            if not t:
                break
            self.i += 1
            y = self.xor()
            if t[1] == 'OR':
                xs.append(y)
            else:
                xs = [E.Nor(self._join(xs, E.Or), y, simplify=False)]
        return self._join(xs, E.Or)

    def xor(self):
        xs = [self.and_()]
        while True:
            t = self.peek('op', {'XOR', 'XNOR'})
            if not t:
                break
            self.i += 1
            y = self.and_()
            if t[1] == 'XOR':
                xs.append(y)
            else:
                xs = [E.Xnor(self._join(xs, E.Xor), y, simplify=False)]
        return self._join(xs, E.Xor)

    def and_(self):
        xs = [self.unary()]
        while True:
            t = self.peek('op', {'AND', 'NAND'})
            if t:
                self.i += 1
                y = self.unary()
                if t[1] == 'AND':
                    xs.append(y)
                else:
                    xs = [E.Nand(self._join(xs, E.And), y, simplify=False)]
            elif (self.peek('id') or self.peek('const') or self.peek('lp')
                  or self.peek('func') or self.peek('op', 'NOT')):
                xs.append(self.unary())          # implicit AND: AB, A(B+C)
            else:
                break
        return self._join(xs, E.And)

    @staticmethod
    def _join(xs, op):
        return xs[0] if len(xs) == 1 else op(*xs, simplify=False)

    def unary(self):
        if self.peek('op', 'NOT'):
            self.i += 1
            return E.Not(self.unary(), simplify=False)
        return self.postfix()

    def postfix(self):
        x = self.atom()
        while self.peek('prime'):
            self.i += 1
            x = E.Not(x, simplify=False)
        return x

    def atom(self):
        t = self.peek()
        if t is None:
            raise BoolError("Unexpected end of expression")
        kind, val = t
        if kind == 'id':
            self.i += 1
            if val not in self.names:
                self.names.append(val)
            return exprvar(val)
        if kind == 'const':
            self.i += 1
            return E.expr(val)
        if kind == 'lp':
            self.i += 1
            x = self.equiv()
            self.take('rp', what="')'")
            return x
        if kind == 'func':
            self.i += 1
            self.take('lp', what="'('")
            args = [self.equiv()]
            while self.peek('comma'):
                self.i += 1
                args.append(self.equiv())
            self.take('rp', what="')'")
            arity = {'Not': 1, 'ITE': 3, 'Implies': 2}.get(val)
            if arity and len(args) != arity:
                raise BoolError(f"{val} takes {arity} argument(s)")
            fn = getattr(E, val)
            return fn(*args, simplify=False)
        raise BoolError(f"Unexpected {val!r}")


def parse_expr(text, single_letter=True):
    p = Parser(text, single_letter)
    return p.parse(), p.names


# ---------------------------------------------------------------------------
# Formatting into several notations
# ---------------------------------------------------------------------------

PREC = {'eq': 1, 'impl': 2, 'or': 3, 'xor': 4, 'and': 5, 'not': 6, 'lit': 7, 'const': 7}


def _names_of(f):
    return {v.uniqid: str(v) for v in f.support}


def short_names(names):
    return all(re.fullmatch(r"[A-Za-z]\d*", n) for n in names)


class Formatter:
    def __init__(self, f, juxtapose=None):
        self.names = _names_of(f)
        if juxtapose is None:
            juxtapose = short_names(self.names.values())
        self.jux = juxtapose

    def fmt(self, ast, style):
        return self._f(ast, style)[0]

    def _wrap(self, child, prec, style, strict=False):
        s, p = self._f(child, style)
        if p < prec or (strict and p == prec):
            s = r'\left(' + s + r'\right)' if style == 'tex' else '(' + s + ')'
        return s

    def _f(self, ast, style):
        op = ast[0]
        if op == 'const':
            return str(ast[1]), 7
        if op == 'lit':
            uid = ast[1]
            name = self.names[abs(uid)]
            if style == 'tex':
                name = re.sub(r"^([A-Za-z]+)_?(\d+)$", r"\1_{\2}", name)
            if uid > 0:
                return name, 7
            return {'tb': name + "'", 'op': '~' + name,
                    'tex': r'\overline{' + name + '}'}[style], 7
        if op == 'not':
            child = ast[1]
            if style == 'tex':
                return r'\overline{' + self._f(child, style)[0] + '}', 7
            if style == 'tb':
                return self._wrap(child, 7, style) + "'", 7
            return '~' + self._wrap(child, 6, style), 6
        args = ast[1:]
        if op in ('or', 'and', 'xor'):
            sep = {
                'or': {'tb': ' + ', 'op': ' | ', 'tex': ' + '},
                'xor': {'tb': ' ⊕ ', 'op': ' ^ ', 'tex': r' \oplus '},
                'and': {'tb': '' if self.jux else '·', 'op': ' & ',
                        'tex': ' ' if self.jux else r' \cdot '},
            }[op][style]
            return sep.join(self._wrap(a, PREC[op], style, strict=(op != 'and' and False)) for a in args), PREC[op]
        if op == 'eq':
            if len(args) == 2:
                sep = {'tb': ' ⊙ ', 'op': ' <=> ', 'tex': r' \odot '}[style]
                return sep.join(self._wrap(a, 2, style) for a in args), 1
            return 'Equal(' + ', '.join(self._f(a, style)[0] for a in args) + ')', 7
        if op == 'impl':
            sep = {'tb': ' → ', 'op': ' => ', 'tex': r' \rightarrow '}[style]
            return self._wrap(args[0], 3, style) + sep + self._wrap(args[1], 2, style), 2
        if op == 'ite':
            inner = ', '.join(self._f(a, style)[0] for a in args)
            return ('\\mathrm{ITE}(' if style == 'tex' else 'ITE(') + inner + ')', 7
        raise BoolError(f"Cannot format {op}")


def fmt_all(f, juxtapose=None):
    """Return a dict of notations for a PyEDA expression."""
    fm = Formatter(f, juxtapose)
    ast = f.to_ast()
    return {'tb': fm.fmt(ast, 'tb'), 'op': fm.fmt(ast, 'op'),
            'tex': fm.fmt(ast, 'tex'), 'py': str(f)}


# ---------------------------------------------------------------------------
# Truth tables
# ---------------------------------------------------------------------------

def natural_key(s):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', s)]


def eval_ast(ast, env):
    op = ast[0]
    if op == 'lit':
        v = env[abs(ast[1])]
        return v if ast[1] > 0 else 1 - v
    if op == 'const':
        return ast[1]
    vals = ast[1:]
    if op == 'not':
        return 1 - eval_ast(vals[0], env)
    if op == 'and':
        return int(all(eval_ast(a, env) for a in vals))
    if op == 'or':
        return int(any(eval_ast(a, env) for a in vals))
    if op == 'xor':
        return sum(eval_ast(a, env) for a in vals) & 1
    if op == 'eq':
        r = {eval_ast(a, env) for a in vals}
        return int(len(r) <= 1)
    if op == 'impl':
        return int((not eval_ast(vals[0], env)) or eval_ast(vals[1], env))
    if op == 'ite':
        return eval_ast(vals[1], env) if eval_ast(vals[0], env) else eval_ast(vals[2], env)
    raise BoolError(f"Cannot evaluate {op}")


def expr_outputs(f, var_names):
    n = len(var_names)
    uid = {name: exprvar(name).uniqid for name in var_names}
    ast = f.to_ast()
    out = []
    for i in range(1 << n):
        env = {uid[v]: (i >> (n - 1 - k)) & 1 for k, v in enumerate(var_names)}
        out.append(str(eval_ast(ast, env)))
    return out


def parse_index_list(text, limit, label):
    """'0, 2, 5-7' -> [0, 2, 5, 6, 7]"""
    out = set()
    if not text or not text.strip():
        return []
    for part in re.split(r"[,\s;]+", text.strip().strip('()[]{}')):
        if not part:
            continue
        m = re.fullmatch(r"(\d+)\s*-\s*(\d+)", part) or re.fullmatch(r"(\d+)\.\.(\d+)", part)
        try:
            if m:
                a, b = int(m.group(1)), int(m.group(2))
                rng = range(min(a, b), max(a, b) + 1)
            else:
                rng = [int(part)]
        except ValueError:
            raise BoolError(f"Bad number {part!r} in {label}")
        for k in rng:
            if k < 0 or k >= limit:
                raise BoolError(f"{label}: {k} is out of range 0..{limit - 1}")
            out.add(k)
    return sorted(out)


def parse_var_list(text):
    if not text or not text.strip():
        return []
    names = [v for v in re.split(r"[,\s]+", text.strip()) if v]
    for v in names:
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", v) or v.upper() in WORD_OPS:
            raise BoolError(f"Invalid variable name {v!r}")
    if len(set(names)) != len(names):
        raise BoolError("Duplicate variable names")
    return names


def default_vars(n):
    return list('ABCDEFGHIJKLMNOP'[:n])


# ---------------------------------------------------------------------------
# Cubes -> expressions
# ---------------------------------------------------------------------------

def cube_literals(cube):
    return sum(c != '-' for c in cube)


def cube_minterms(cube):
    pos = [i for i, c in enumerate(cube) if c == '-']
    n = len(cube)
    base = int(cube.replace('-', '0'), 2) if n else 0
    res = []
    for bits in itertools.product((0, 1), repeat=len(pos)):
        v = base
        for p, b in zip(pos, bits):
            if b:
                v |= 1 << (n - 1 - p)
        res.append(v)
    return sorted(res)


def sop_from_cubes(cubes, var_names):
    xs = [exprvar(v) for v in var_names]
    terms = []
    for cube in cubes:
        lits = [xs[i] if c == '1' else ~xs[i] for i, c in enumerate(cube) if c != '-']
        terms.append(E.And(*lits, simplify=False) if lits else E.expr(1))
    if not terms:
        return E.expr(0)
    if any(t.is_one() for t in terms):
        return E.expr(1)
    return E.Or(*terms, simplify=False)


def pos_from_cubes(cubes, var_names):
    """Cubes cover the zeros; each becomes a sum term."""
    xs = [exprvar(v) for v in var_names]
    clauses = []
    for cube in cubes:
        lits = [xs[i] if c == '0' else ~xs[i] for i, c in enumerate(cube) if c != '-']
        clauses.append(E.Or(*lits, simplify=False) if lits else E.expr(0))
    if not clauses:
        return E.expr(1)
    if any(c.is_zero() for c in clauses):
        return E.expr(0)
    return E.And(*clauses, simplify=False)


def sort_cubes(cubes):
    return sorted(cubes, key=lambda c: (cube_literals(c), [{'1': 0, '0': 1, '-': 2}[x] for x in c]))


# ---------------------------------------------------------------------------
# Quine-McCluskey with Petrick's method (exact), with step trace
# ---------------------------------------------------------------------------

def _combine(a, b):
    diff = -1
    for i, (x, y) in enumerate(zip(a, b)):
        if x != y:
            if x == '-' or y == '-' or diff >= 0:
                return None
            diff = i
    if diff < 0:
        return None
    return a[:diff] + '-' + a[diff + 1:]


def quine_mccluskey(n, on, dc):
    """Return a dict describing every step and the minimal covers."""
    required = sorted(on)
    if not required:
        return {'columns': [], 'primes': [], 'essential': [], 'chart_minterms': [],
                'solutions': [[]], 'petrick': None, 'exact': True}
    allm = sorted(set(on) | set(dc))
    full = '-' * n
    if len(allm) == 1 << n:
        return {'columns': [], 'primes': [{'cube': full, 'minterms': allm}],
                'essential': [full], 'chart_minterms': required,
                'solutions': [[full]], 'petrick': None, 'exact': True}

    current = {format(m, f'0{n}b'): {m} for m in allm}
    columns = []
    primes = {}
    while current:
        used = set()
        nxt = {}
        keys = sorted(current, key=lambda c: (c.count('1'), c))
        by_ones = {}
        for c in keys:
            by_ones.setdefault(c.count('1'), []).append(c)
        for k in sorted(by_ones):
            for a in by_ones[k]:
                for b in by_ones.get(k + 1, ()):
                    c = _combine(a, b)
                    if c:
                        used.add(a)
                        used.add(b)
                        nxt.setdefault(c, current[a] | current[b])
        groups = [{'ones': k, 'items': [{'cube': c, 'minterms': sorted(current[c]),
                                         'used': c in used} for c in by_ones[k]]}
                  for k in sorted(by_ones)]
        columns.append(groups)
        for c in keys:
            if c not in used:
                primes[c] = current[c]
        current = nxt

    pis = [{'cube': c, 'minterms': sorted(ms)} for c, ms in primes.items()]
    pis.sort(key=lambda p: (-len(p['minterms']), p['cube']))
    req = set(required)

    # essential prime implicants
    essential = []
    for m in required:
        cov = [p['cube'] for p in pis if m in p['minterms']]
        if len(cov) == 1 and cov[0] not in essential:
            essential.append(cov[0])
    covered = set()
    for p in pis:
        if p['cube'] in essential:
            covered |= set(p['minterms'])
    remaining = sorted(req - covered)

    candidates = [p for p in pis if p['cube'] not in essential
                  and set(p['minterms']) & set(remaining)]
    petrick = None
    exact = True
    if not remaining:
        sols = [[]]
    else:
        clauses = []
        for m in remaining:
            cl = frozenset(i for i, p in enumerate(candidates) if m in p['minterms'])
            if cl not in clauses:
                clauses.append(cl)
        petrick = {
            'labels': [{'label': f'P{i + 1}', 'cube': p['cube']} for i, p in enumerate(candidates)],
            'clauses': [sorted(c) for c in clauses],
            'remaining': remaining,
        }
        sols, exact = _petrick(clauses, candidates)
        petrick['products'] = [sorted(s) for s in sols[:12]]
        sols = [[candidates[i]['cube'] for i in s] for s in sols]
    solutions = [sort_cubes(essential + s) for s in sols]
    # keep only minimum cost solutions
    def cost(sol):
        return (len(sol), sum(cube_literals(c) for c in sol))
    best = min(cost(s) for s in solutions)
    solutions = [s for s in solutions if cost(s) == best]
    uniq = []
    for s in solutions:
        if s not in uniq:
            uniq.append(s)
    return {'columns': columns, 'primes': pis, 'essential': sort_cubes(essential),
            'chart_minterms': required, 'solutions': uniq[:8], 'petrick': petrick,
            'exact': exact}


def _petrick(clauses, candidates):
    clauses = sorted(clauses, key=len)
    products = {frozenset()}
    for cl in clauses:
        new = set()
        for p in products:
            if p & cl:
                new.add(p)
            else:
                for i in cl:
                    new.add(p | {i})
        # absorption: X + XY = X
        ordered = sorted(new, key=len)
        kept = []
        for p in ordered:
            if not any(q <= p for q in kept):
                kept.append(p)
        products = set(kept)
        if len(products) > PETRICK_LIMIT:
            return _branch_and_bound(clauses, candidates)

    def cost(p):
        return (len(p), sum(cube_literals(candidates[i]['cube']) for i in p))
    best = min(cost(p) for p in products)
    return sorted((sorted(p) for p in products if cost(p) == best)), True


def _branch_and_bound(clauses, candidates, time_limit=3.0):
    """Exact minimum cover (terms, then literals) by branch and bound."""
    import time
    deadline = time.monotonic() + time_limit
    clauses = [frozenset(c) for c in clauses]
    lits = [cube_literals(c['cube']) for c in candidates]
    g = _greedy(clauses, candidates)
    best = [(len(g), sum(lits[i] for i in g)), [g]]
    finished = [True]

    def lower_bound(left):
        # clauses pairwise disjoint need distinct terms
        lb, used = 0, set()
        for cl in sorted(left, key=len):
            if not (cl & used):
                lb += 1
                used |= cl
        return lb

    def rec(left, chosen, cost):
        if time.monotonic() > deadline:
            finished[0] = False
            return
        if not left:
            key = (len(chosen), cost)
            if key < best[0]:
                best[0], best[1] = key, [sorted(chosen)]
            elif key == best[0] and len(best[1]) < 8 and sorted(chosen) not in best[1]:
                best[1].append(sorted(chosen))
            return
        if (len(chosen) + lower_bound(left), cost) > best[0]:
            return
        cl = min(left, key=len)
        for i in sorted(cl, key=lambda k: (-sum(k in c for c in left), lits[k])):
            chosen.append(i)
            rec([c for c in left if i not in c], chosen, cost + lits[i])
            chosen.pop()

    rec(clauses, [], 0)
    return best[1], finished[0]


def _greedy(clauses, candidates):
    left = list(clauses)
    chosen = []
    while left:
        counts = {}
        for cl in left:
            for i in cl:
                counts[i] = counts.get(i, 0) + 1
        i = max(counts, key=lambda k: (counts[k], -cube_literals(candidates[k]['cube'])))
        chosen.append(i)
        left = [cl for cl in left if i not in cl]
    return sorted(chosen)


# ---------------------------------------------------------------------------
# Espresso (heuristic, works for many variables)
# ---------------------------------------------------------------------------

def espresso_cubes(var_names, outputs):
    """Run PyEDA's Espresso on a textbook-ordered output list; returns cubes."""
    n = len(var_names)
    if '1' not in outputs:
        return []
    if '0' not in outputs:
        return ['-' * n]
    xs = [exprvar(v) for v in var_names]
    # pyeda index bit k corresponds to inputs[k]; use reversed vars so that
    # its index equals our textbook index.
    tt = truthtable(list(reversed(xs)), ''.join(outputs))
    (g,) = espresso_tts(tt)
    return expr_to_cubes(g, var_names)


def expr_to_cubes(g, var_names):
    pos = {exprvar(v).uniqid: i for i, v in enumerate(var_names)}
    n = len(var_names)
    ast = g.to_ast()
    if ast[0] == 'const':
        return ['-' * n] if ast[1] else []
    terms = ast[1:] if ast[0] == 'or' else [ast]
    cubes = []
    for t in terms:
        lits = t[1:] if t[0] == 'and' else [t]
        c = ['-'] * n
        for lit in lits:
            c[pos[abs(lit[1])]] = '1' if lit[1] > 0 else '0'
        cubes.append(''.join(c))
    return sort_cubes(cubes)


# ---------------------------------------------------------------------------
# Function-level analysis
# ---------------------------------------------------------------------------

def resolve_outputs(outputs, cubes):
    """Assign don't cares according to a SOP cover."""
    covered = set()
    for c in cubes:
        covered.update(cube_minterms(c))
    return ['1' if (o == '1' or (o == '-' and i in covered)) else '0'
            for i, o in enumerate(outputs)]


def anf(var_names, bits):
    """Algebraic normal form (Reed-Muller / Zhegalkin polynomial)."""
    n = len(var_names)
    a = [int(b) for b in bits]
    for k in range(n):
        step = 1 << k
        for i in range(1 << n):
            if i & step:
                a[i] ^= a[i ^ step]
    monos = [i for i in range(1 << n) if a[i]]
    monos.sort(key=lambda i: (bin(i).count('1'), -i))
    xs = [exprvar(v) for v in var_names]
    terms = []
    for i in monos:
        lits = [xs[k] for k in range(n) if (i >> (n - 1 - k)) & 1]
        terms.append(E.And(*lits, simplify=False) if lits else E.expr(1))
    if not terms:
        expr_ = E.expr(0)
    elif len(terms) == 1:
        expr_ = terms[0]
    else:
        expr_ = E.Xor(*terms, simplify=False)
    degree = max((bin(i).count('1') for i in monos), default=0)
    return expr_, degree


def post_classes(bits):
    n = (len(bits) - 1).bit_length()
    N = len(bits)
    b = [int(x) for x in bits]
    t0 = b[0] == 0
    t1 = b[-1] == 1
    self_dual = all(b[i] != b[N - 1 - i] for i in range(N))
    monotone = all(b[i] <= b[i | (1 << k)] for i in range(N) for k in range(n))
    return {'T0 (preserves 0)': t0, 'T1 (preserves 1)': t1,
            'Self-dual': self_dual, 'Monotone': monotone}


def cofactor_bits(bits, n, k, val):
    """Cofactor as a function still over all n vars (independent of var k)."""
    out = []
    shift = n - 1 - k
    for i in range(len(bits)):
        j = (i | (1 << shift)) if val else (i & ~(1 << shift))
        out.append(bits[j])
    return out


def fn_expr(var_names, bits):
    """Small SOP expression for a fully specified function (espresso)."""
    return sop_from_cubes(espresso_cubes(var_names, bits), var_names)


def analyze_function(var_names, outputs, source_expr=None, juxtapose=None):
    n = len(var_names)
    if juxtapose is None:
        juxtapose = short_names(var_names)

    def F(e):
        return fmt_all(e, juxtapose)

    on = [i for i, o in enumerate(outputs) if o == '1']
    off = [i for i, o in enumerate(outputs) if o == '0']
    dc = [i for i, o in enumerate(outputs) if o == '-']

    res = {'vars': var_names, 'n': n, 'outputs': outputs,
           'minterms': on, 'maxterms': off, 'dontcares': dc}

    # ---- canonical forms
    full_on = [format(i, f'0{n}b') for i in on]
    full_off = [format(i, f'0{n}b') for i in off]
    res['canonical'] = {
        'sop': F(sop_from_cubes(full_on, var_names)),
        'pos': F(pos_from_cubes(full_off, var_names)),
    }

    # ---- exact minimization (QM + Petrick), SOP on ones, POS on zeros
    qm_sop = quine_mccluskey(n, on, dc)
    qm_pos = quine_mccluskey(n, off, dc)
    res['qm'] = {'sop': qm_sop, 'pos': qm_pos}

    def pack(sols, builder, kind):
        best = sols[0]
        lits = sum(cube_literals(c) for c in best)
        multi = [c for c in best if cube_literals(c) > 1]
        nterms = len(best)
        gates2 = len(multi) + (1 if nterms > 1 else 0)
        inputs = sum(cube_literals(c) for c in multi) + (nterms if nterms > 1 else 0)
        inv = len({i for c in best for i, ch in enumerate(c)
                   if ch == ('0' if kind == 'sop' else '1')})
        return {
            'cubes': best,
            'expr': F(builder(best, var_names)),
            'alternatives': [{'cubes': s, 'expr': F(builder(s, var_names))} for s in sols[1:]],
            'cost': {'terms': nterms, 'literals': lits, 'gates': gates2,
                     'gate_inputs': inputs, 'inverters': inv},
        }

    min_sop = pack(qm_sop['solutions'], sop_from_cubes, 'sop')
    min_pos = pack(qm_pos['solutions'], pos_from_cubes, 'pos')
    res['minimal'] = {'sop': min_sop, 'pos': min_pos, 'exact': qm_sop['exact'] and qm_pos['exact']}

    # Espresso for comparison
    esp_sop = espresso_cubes(var_names, outputs)
    esp_pos = espresso_cubes(var_names, ['1' if o == '0' else '0' if o == '1' else '-' for o in outputs])
    res['espresso'] = {'sop': {'cubes': esp_sop, 'expr': F(sop_from_cubes(esp_sop, var_names))},
                       'pos': {'cubes': esp_pos, 'expr': F(pos_from_cubes(esp_pos, var_names))}}

    # NAND-NAND and NOR-NOR realizations
    xs = [exprvar(v) for v in var_names]

    def lits_of(c, pos_form=False):
        out = []
        for i, ch in enumerate(c):
            if ch == '-':
                continue
            positive = (ch == '1') != pos_form
            out.append(xs[i] if positive else ~xs[i])
        return out

    sop_c, pos_c = min_sop['cubes'], min_pos['cubes']
    if sop_c and cube_literals(sop_c[0]) or len(sop_c) > 1:
        inner = [E.Nand(*l, simplify=False) if len(l) > 1 else E.Not(l[0], simplify=False)
                 for l in (lits_of(c) for c in sop_c)]
        nand = E.Nand(*inner, simplify=False) if len(inner) > 1 else E.Not(inner[0], simplify=False)
        res['minimal']['nand'] = F(nand)
    if pos_c and cube_literals(pos_c[0]) or len(pos_c) > 1:
        inner = [E.Nor(*l, simplify=False) if len(l) > 1 else E.Not(l[0], simplify=False)
                 for l in (lits_of(c, True) for c in pos_c)]
        nor = E.Nor(*inner, simplify=False) if len(inner) > 1 else E.Not(inner[0], simplify=False)
        res['minimal']['nor'] = F(nor)

    # ---- the concrete function (don't cares resolved by the minimal SOP)
    bits = resolve_outputs(outputs, min_sop['cubes'])
    res['resolved'] = bits
    count = bits.count('1')
    f_expr = source_expr if source_expr is not None else sop_from_cubes(min_sop['cubes'], var_names)

    # complement and dual
    comp_cubes = espresso_cubes(var_names, ['1' if b == '0' else '0' for b in bits])
    dual_bits = ['1' if bits[(1 << n) - 1 - i] == '0' else '0' for i in range(1 << n)]
    a_expr, a_deg = anf(var_names, bits)
    pc = post_classes(bits)
    pc['Linear (affine)'] = a_deg <= 1
    res['properties'] = {
        'satisfiable': count > 0,
        'tautology': count == len(bits),
        'contradiction': count == 0,
        'satisfy_count': count,
        'rows': len(bits),
        'post': pc,
        'functionally_complete_alone': not any(pc.values()),
        'support': [v for k, v in enumerate(var_names)
                    if cofactor_bits(bits, n, k, 0) != cofactor_bits(bits, n, k, 1)],
    }
    res['derived'] = {
        'complement': F(sop_from_cubes(comp_cubes, var_names)),
        'dual': F(fn_expr(var_names, dual_bits)),
        'anf': F(a_expr),
        'anf_degree': a_deg,
    }

    # ---- per-variable: Shannon cofactors, Boolean difference, quantifiers, unateness
    per_var = []
    for k, v in enumerate(var_names):
        f0 = cofactor_bits(bits, n, k, 0)
        f1 = cofactor_bits(bits, n, k, 1)
        diff = ['1' if a != b else '0' for a, b in zip(f0, f1)]
        ex = ['1' if '1' in (a, b) else '0' for a, b in zip(f0, f1)]
        fa = ['1' if a == b == '1' else '0' for a, b in zip(f0, f1)]
        pos_unate = all(a <= b for a, b in zip(f0, f1))
        neg_unate = all(a >= b for a, b in zip(f0, f1))
        x = exprvar(v)
        e1, e0 = fn_expr(var_names, f1), fn_expr(var_names, f0)
        shannon = E.Or(E.And(x, e1, simplify=False), E.And(~x, e0, simplify=False), simplify=False)
        per_var.append({
            'var': v,
            'f1': F(e1), 'f0': F(e0),
            'shannon': F(shannon),
            'difference': F(fn_expr(var_names, diff)),
            'exists': F(fn_expr(var_names, ex)),
            'forall': F(fn_expr(var_names, fa)),
            'unate': 'independent' if pos_unate and neg_unate else
                     'positive unate' if pos_unate else
                     'negative unate' if neg_unate else 'binate',
        })
    res['per_var'] = per_var

    # ---- BDD
    try:
        res['bdd'] = expr2bdd(f_expr).to_dot()
    except Exception as exc:  # pragma: no cover
        res['bdd'] = None
        res['bdd_error'] = str(exc)
    return res


def expression_forms(f, juxtapose=None):
    """Transformations of an expression that PyEDA provides directly."""
    def F(e):
        return fmt_all(e, juxtapose)

    out = {'original': F(f)}
    steps = [
        ('simplified', 'Simplified (PyEDA simplify)', lambda g: g.simplify()),
        ('nnf', 'Negation normal form (NNF)', lambda g: g.to_nnf()),
        ('dnf', 'Disjunctive normal form (DNF)', lambda g: g.to_dnf()),
        ('cnf', 'Conjunctive normal form (CNF)', lambda g: g.to_cnf()),
        ('blake', 'Blake canonical form (all prime implicants)', lambda g: g.complete_sum()),
    ]
    forms = []
    for key, label, fn in steps:
        try:
            g = fn(f)
            forms.append({'key': key, 'label': label, 'expr': F(g)})
        except Exception as exc:
            forms.append({'key': key, 'label': label, 'error': str(exc)})
    try:
        t = f.simplify().tseitin()
        forms.append({'key': 'tseitin', 'label': 'Tseitin encoding (equisatisfiable CNF)',
                      'expr': fmt_all(t, False)})
    except Exception as exc:
        forms.append({'key': 'tseitin', 'label': 'Tseitin encoding', 'error': str(exc)})
    out['forms'] = forms
    s = f.simplify()
    out['stats'] = {'size': f.size, 'depth': f.depth,
                    'is_dnf': bool(s.is_dnf()), 'is_cnf': bool(s.is_cnf())}
    return out


# ---------------------------------------------------------------------------
# Public entry points
# ---------------------------------------------------------------------------

FUNC_LINE = re.compile(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:\([^)]*\))?\s*=(?![=>])\s*(.*)$", re.S)


def default_fn_names(k):
    return ['f'] if k == 1 else [f'f{i + 1}' for i in range(k)]


def _check_names(names):
    seen = set()
    for nm in names:
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", nm):
            raise BoolError(f"Invalid function name {nm!r}")
        if nm in seen:
            raise BoolError(f"Duplicate function name {nm!r}")
        seen.add(nm)


def split_functions(text):
    """'F = AB + C\nG = A'B' -> [('F', 'AB + C'), ('G', "A'B")]; names optional."""
    lines = [ln for ln in re.split(r"[\n;]+", text or '') if ln.strip()]
    if not lines:
        raise BoolError("Enter an expression")
    out = []
    for ln in lines:
        m = FUNC_LINE.match(ln)
        out.append((m.group(1), m.group(2)) if m else (None, ln))
    defaults = default_fn_names(len(out))
    named = [(nm or defaults[i], ex) for i, (nm, ex) in enumerate(out)]
    _check_names([nm for nm, _ in named])
    return named


def multi_output(var_names, names, outputs_list, separate, jux):
    """Joint Espresso minimization that shares product (or sum) terms."""
    n = len(var_names)
    xs = [exprvar(v) for v in reversed(var_names)]
    result = {}
    for kind in ('sop', 'pos'):
        outs = outputs_list if kind == 'sop' else [
            ['1' if o == '0' else '0' if o == '1' else '-' for o in outs] for outs in outputs_list]
        cubes_per = [None] * len(outs)
        todo = []
        for i, o in enumerate(outs):
            if '1' not in o:
                cubes_per[i] = []
            elif '0' not in o:
                cubes_per[i] = ['-' * n]
            else:
                todo.append(i)
        if todo:
            tts = [truthtable(xs, ''.join(outs[i])) for i in todo]
            for i, g in zip(todo, espresso_tts(*tts)):
                cubes_per[i] = expr_to_cubes(g, var_names)
        builder = sop_from_cubes if kind == 'sop' else pos_from_cubes
        terms = []
        for cubes, nm in zip(cubes_per, names):
            for c in cubes:
                t = next((t for t in terms if t['cube'] == c), None)
                if t is None:
                    t = {'cube': c, 'used_by': []}
                    terms.append(t)
                t['used_by'].append(nm)
        terms.sort(key=lambda t: (-len(t['used_by']), cube_literals(t['cube']), t['cube']))
        for t in terms:
            t['expr'] = fmt_all(builder([t['cube']], var_names), jux)
        result[kind] = {
            'terms': terms,
            'functions': [{'name': nm, 'cubes': c, 'expr': fmt_all(builder(c, var_names), jux)}
                          for nm, c in zip(names, cubes_per)],
            'cost': _shared_cost(cubes_per),
            'separate_cost': _shared_cost([sep[kind] for sep in separate]),
            'shared': sum(len(t['used_by']) > 1 for t in terms),
        }
    return result


def _shared_cost(cubes_per):
    distinct = {c for cubes in cubes_per for c in cubes}
    gates1 = [c for c in distinct if cube_literals(c) > 1]
    gates2 = [cubes for cubes in cubes_per if len(cubes) > 1]
    return {
        'distinct_terms': len(distinct),
        'gates': len(gates1) + len(gates2),
        'gate_inputs': sum(cube_literals(c) for c in gates1) + sum(len(c) for c in gates2),
    }


def _build(var_names, named_outputs, extra=None, jux=None):
    """named_outputs: list of (name, outputs, source_expr_or_None)."""
    if jux is None:
        jux = short_names(var_names)
    functions = []
    for i, (nm, outs, src) in enumerate(named_outputs):
        r = analyze_function(var_names, outs, source_expr=src, juxtapose=jux)
        r['name'] = nm
        if extra and extra[i]:
            r.update(extra[i])
        functions.append(r)
    res = {'vars': var_names, 'n': len(var_names), 'functions': functions, 'multi': None}
    if len(functions) > 1:
        res['multi'] = multi_output(
            var_names, [f['name'] for f in functions], [f['outputs'] for f in functions],
            [{'sop': f['minimal']['sop']['cubes'], 'pos': f['minimal']['pos']['cubes']} for f in functions],
            jux)
    return res


def _vars_for_terms(req):
    var_names = parse_var_list(req.get('vars', ''))
    if not var_names:
        n = int(req.get('nvars') or 0)
        if not 1 <= n <= MAX_TABLE_VARS:
            raise BoolError(f"Choose 1 to {MAX_TABLE_VARS} variables")
        var_names = default_vars(n)
    if len(var_names) > MAX_TABLE_VARS:
        raise BoolError(f"At most {MAX_TABLE_VARS} variables for tables")
    return var_names


def analyze(req):
    mode = req.get('mode', 'expr')
    single = bool(req.get('single_letter', True))
    var_names = parse_var_list(req.get('vars', ''))

    if mode == 'expr':
        parsed = []
        for nm, text in split_functions(req.get('expr', '')):
            try:
                f, appeared = parse_expr(text, single)
            except BoolError as exc:
                raise BoolError(f"{nm}: {exc}")
            parsed.append((nm, f, appeared))
        names = sorted({str(v) for _, f, ap in parsed for v in list(f.support)} |
                       {a for _, _, ap in parsed for a in ap}, key=natural_key)
        if var_names:
            missing = [v for v in names if v not in var_names]
            if missing:
                raise BoolError("Variable list is missing: " + ', '.join(missing))
        else:
            var_names = names
        jux = short_names(var_names)
        forms = [{'expression': expression_forms(f, jux)} for _, f, _ in parsed]
        if len(var_names) > MAX_TABLE_VARS:
            functions = []
            for (nm, f, _), fm in zip(parsed, forms):
                dnf = f.to_dnf()
                cubes = [] if dnf.is_zero() else expr_to_cubes(
                    dnf if dnf.is_one() else espresso_exprs(dnf)[0], var_names)
                functions.append(dict(fm, name=nm, too_many=True,
                                      espresso_sop=fmt_all(sop_from_cubes(cubes, var_names), jux)))
            return {'mode': 'expr', 'vars': var_names, 'n': len(var_names),
                    'too_many': True, 'functions': functions, 'multi': None}
        if not var_names:
            raise BoolError("The expression is a constant; add variables in the "
                            "variable list to build a table (e.g. A,B)")
        res = _build(var_names, [(nm, expr_outputs(f, var_names), f) for nm, f, _ in parsed],
                     extra=forms, jux=jux)
        res['mode'] = 'expr'
        return res

    if mode in ('minterms', 'maxterms'):
        var_names = _vars_for_terms(req)
        N = 1 << len(var_names)
        specs = req.get('functions') or [{'name': req.get('name', ''), 'terms': req.get('terms', ''),
                                          'dontcares': req.get('dontcares', '')}]
        defaults = default_fn_names(len(specs))
        fill, mark = ('0', '1') if mode == 'minterms' else ('1', '0')
        named = []
        for i, sp in enumerate(specs):
            nm = (sp.get('name') or '').strip() or defaults[i]
            terms = parse_index_list(sp.get('terms', ''), N, f"{nm} {mode}")
            dcs = parse_index_list(sp.get('dontcares', ''), N, f"{nm} don't cares")
            both = set(terms) & set(dcs)
            if both:
                raise BoolError(f"{nm}: listed both as term and don't care: {sorted(both)}")
            outputs = [fill] * N
            for t in terms:
                outputs[t] = mark
            for d in dcs:
                outputs[d] = '-'
            named.append((nm, outputs, None))
        _check_names([nm for nm, _, _ in named])
        res = _build(var_names, named)
        res['mode'] = mode
        return res

    if mode == 'table':
        specs = req.get('functions') or [{'name': req.get('name', ''), 'outputs': req.get('outputs', [])}]
        defaults = default_fn_names(len(specs))
        named = []
        n = None
        for i, sp in enumerate(specs):
            nm = (sp.get('name') or '').strip() or defaults[i]
            outputs = [str(o).upper().replace('X', '-') for o in sp.get('outputs', [])]
            k = (len(outputs) - 1).bit_length() if outputs else 0
            if not outputs or len(outputs) != 1 << k or k < 1:
                raise BoolError("Truth table must have 2^n rows")
            if n is not None and k != n:
                raise BoolError("All functions must have the same number of rows")
            n = k
            if any(o not in '01-' for o in outputs):
                raise BoolError("Outputs must be 0, 1 or X")
            named.append((nm, outputs, None))
        if n > MAX_TABLE_VARS:
            raise BoolError(f"At most {MAX_TABLE_VARS} variables for tables")
        if len(var_names) != n:
            var_names = default_vars(n)
        _check_names([nm for nm, _, _ in named])
        res = _build(var_names, named)
        res['mode'] = 'table'
        return res

    raise BoolError(f"Unknown mode {mode!r}")


def equivalence(req):
    single = bool(req.get('single_letter', True))
    f, _ = parse_expr(req.get('a', ''), single)
    g, _ = parse_expr(req.get('b', ''), single)
    names = sorted({str(v) for v in f.support} | {str(v) for v in g.support}, key=natural_key)
    if len(names) > 16:
        raise BoolError("At most 16 variables for equivalence checking")
    jux = short_names(names)
    if names:
        fo, go = expr_outputs(f, names), expr_outputs(g, names)
    else:
        fo, go = expr_outputs(f, []), expr_outputs(g, [])
    diff = [i for i in range(len(fo)) if fo[i] != go[i]]
    n = len(names)
    return {
        'vars': names,
        'equivalent': not diff,
        'a': fmt_all(f, jux), 'b': fmt_all(g, jux),
        'a_min': fmt_all(sop_from_cubes(espresso_cubes(names, fo), names), jux) if names else fmt_all(f, jux),
        'b_min': fmt_all(sop_from_cubes(espresso_cubes(names, go), names), jux) if names else fmt_all(g, jux),
        'differences': [{'index': i, 'bits': format(i, f'0{n}b') if n else '', 'a': fo[i], 'b': go[i]}
                        for i in diff[:64]],
        'difference_count': len(diff),
        'rows': len(fo),
    }
