# Math and footnotes

## Inline math

The cost is $c = n \cdot p$ per order, and $\sum_{i=1}^{n} x_i$ is the total.
A literal dollar sign stays text: it costs \$5 and $5 is not math either.

## Block math

$$
\mathrm{SLA}(t) = \begin{cases}
  1 & t \le 24 \\
  e^{-\lambda (t - 24)} & t > 24
\end{cases}
$$

$$
\int_0^\infty e^{-x^2}\,dx = \frac{\sqrt{\pi}}{2}
$$

## Math in a fenced block

```math
A = \begin{pmatrix} a & b \\ c & d \end{pmatrix}
```

## Footnotes

A claim with a footnote.[^1] Another with a named one.[^note] Reused: [^1].

[^1]: The first footnote.
[^note]: A named footnote with **markup** and a second paragraph.

    Indented continuation paragraph inside the footnote.

## Other inline syntax

Autolink <https://example.com>, ~~strikethrough~~, `code with `` backticks`,
an escaped \*asterisk\*, an HTML inline <kbd>Ctrl</kbd>+<kbd>C</kbd>, and a
reference link [ref][r1].

[r1]: https://example.com/reference "Reference title"
