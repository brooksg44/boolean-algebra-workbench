# Boolean Algebra Workbench

A local web app for Boolean algebra built on [PyEDA](https://github.com/cjdrake/pyeda).

![Summary: canonical and minimized forms](docs/screenshots/summary.png)

## Run

**macOS / Linux**

```sh
./run.sh
```

**Windows**

Double-click `run.bat` (or run it from a Command Prompt).

PyEDA only publishes a prebuilt Windows package for **64-bit Python 3.12**, so `run.bat` needs
one of these:

- [uv](https://docs.astral.sh/uv/) (recommended, it downloads Python 3.12 for you):
  `powershell -c "irm https://astral.sh/uv/install.ps1 | iex"`
- Python 3.12 (64-bit) from [python.org](https://www.python.org/downloads/), which provides the `py -3.12` launcher

The first run creates `.venv` (Python 3.12) and installs PyEDA and Flask, then opens
http://127.0.0.1:5050. Set `PORT` to use a different port (`set PORT=8080` on Windows).
If setup fails, delete the `.venv` folder and run it again.

## Input

- **Expression**: textbook (`AB' + C`, `(A+B)'`), operator (`a & ~b | c`), word
  (`A AND NOT B`), XOR/XNOR/NAND/NOR, `=>`, `<=>`, and PyEDA functions such as
  `ITE`, `Majority`, `OneHot`. Optional variable order (also adds unused variables).
- **Minterms** `Σm(...) + d(...)`, **Maxterms** `ΠM(...) · D(...)`, ranges like `3-7`.
- **Editor**: blank function; click truth-table outputs or K-map cells to cycle 0/1/X.
- **Equivalence** checker with counterexamples.

### Multiple outputs

Every input mode takes several functions over the same variables:

- Expression: one per line (or `;`), optionally named: `S = A ⊕ B ⊕ C` / `Cout = AB + C(A ⊕ B)`
- Σm / ΠM: **+ Add output function** adds a row per output
- Editor: list output names, e.g. `F,G`

Pick the function to inspect from the **Function** bar. The truth table shows every output column.
The K-Map tab has **All outputs side by side**; its Joint SOP/POS overlay colors each shared term the
same on every map (hover a legend term to highlight it everywhere). Link: `...&tab=kmap&all=1`.
The **Multi-output** tab minimizes all outputs together (Espresso multi-output) and shows the
shared product/sum terms, joint vs separate cost, and a circuit where shared gates feed several outputs.

## Output

- Σm / ΠM notation, canonical SOP (sum of minterms) and canonical POS (product of maxterms)
- Exact minimal SOP and POS (Quine–McCluskey + Petrick's method, branch and bound for
  hard cases) with every equal-cost alternative, plus PyEDA's Espresso result
- Full Quine–McCluskey trace: combining columns, prime implicant chart, essential primes, Petrick's expression
- Interactive Karnaugh maps (1–6 variables) with group outlines for minimal SOP/POS and all primes
- Truth table with minterm and maxterm for each row
- NAND–NAND and NOR–NOR forms, complement, dual, Reed–Muller (ANF)
- PyEDA transforms: simplify, NNF, DNF, CNF, Blake canonical form, Tseitin
- Properties: satisfiability, tautology, Post's classes (functional completeness), support
- Per variable: Shannon expansion, cofactors, Boolean difference, ∃/∀ quantification, unateness
- Two-level gate diagram and a BDD diagram
- **LD (Ladder)** tab: PLC ladder rungs (one per output, NO/NC contacts, coils) from minimal SOP, minimal POS
  or joint multi-output SOP, plus IEC 61131-3 Structured Text. Link: `...&tab=ld&ld=pos`
- Notation switch: textbook, rendered math, operators, PyEDA

Truth tables, K-maps and exact minimization handle up to 8 variables; larger expressions
get Espresso and the PyEDA transforms.

## Screenshots

### Karnaugh maps: multiple outputs side by side
Joint minimization colors each shared term the same on every map (here `BD` is shared by F and G).

![K-maps side by side](docs/screenshots/kmap.png)

### Quine–McCluskey, step by step
Combining columns, the prime implicant chart with essential primes, and Petrick's method.

![Quine-McCluskey trace](docs/screenshots/quine-mccluskey.png)

### Multi-output minimization
Shared product terms, joint vs separate cost, and a circuit where one gate feeds several outputs.

![Multi-output tab](docs/screenshots/multi-output.png)

### Ladder diagram (LD)
PLC rungs with NO/NC contacts and coils, a before/after minimization comparison, and Structured Text.

![Ladder diagram](docs/screenshots/ladder.png)

### Two-level gate circuit

![Circuit](docs/screenshots/circuit.png)
