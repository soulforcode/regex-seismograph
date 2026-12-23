# Regex Seismograph

Some regular expressions freeze a program when they meet the wrong input. Type a pattern, and this tool tells you whether that can happen, finds an input that triggers it, and draws what the regex engine does with that input.

**Live demo:** https://soulforcode.github.io/regex-seismograph/

[Türkçe README](README.tr.md)

![The pattern ^(\w+\s?)*$ is reported as exponential. Below, a chart shows the engine jumping back and forth over nine characters hundreds of times.](docs/screenshot.jpg)

The chart reads like a seismograph. Height is the position in the input, and time runs to the right. A healthy pattern climbs once and comes back down. The one above keeps falling back to try again: 766 reads for 9 characters.

## Why this matters

Most languages match regular expressions by backtracking: try one way, and if it fails, go back and try another. For some patterns the number of ways grows so fast that a short string keeps the CPU busy for days. This is called ReDoS (regular expression denial of service), and it has caused real outages:

- [Cloudflare, 2019](https://blog.cloudflare.com/details-of-the-cloudflare-outage-on-july-2-2019/): one new firewall rule used up the CPU on servers worldwide.
- [Stack Overflow, 2016](https://adtmag.com/Blogs/Dev-Watch/2016/07/stack-overflow-crash.aspx): a post with a long run of whitespace took the site down.

Both patterns are among the examples in the app.

## Features

- **A verdict with evidence.** Exponential, polynomial (with the measured degree) or linear. A pattern is only called dangerous after an actual input was found and its cost was seen to grow.
- **The triggering input**, which you can copy as one line of JavaScript.
- **The trace**: every character the engine reads, in order, with a slider for the input length.
- **The cause**: a railroad diagram with the competing loops in red, and a short explanation.
- **A real test**: the browser's own engine is timed on longer and longer inputs, in a thread that is stopped if it hangs.
- **Shareable links**: the pattern is kept in the address.

Everything runs in the browser. There is no server, and nothing you type is sent anywhere.

![The two loops that repeat \w are drawn in red. Next to them, a chart shows the browser's own engine needing 1.3 seconds for 28 characters.](docs/explanation.jpg)

## Getting started

You need [Node.js](https://nodejs.org) 24 or newer.

```sh
npm install
npm run dev      # start a local server and open the address it prints
npm test         # run the tests
npm run build    # type-check and write the static site to dist/
```

To publish on GitHub Pages, choose **GitHub Actions** as the source under *Settings > Pages*, then run the *Deploy to GitHub Pages* workflow from the *Actions* tab.

The analysis does not depend on the page, so you can also call it from code. Node.js runs the TypeScript files directly:

```js
import { analyze } from './src/core/analyze.ts';

const { verdict, attack } = analyze('^(a+)+$');
console.log(verdict);             // "exponential"
console.log(attack.growth.base);  // about 2: each extra "a" doubles the work
```

## How it works

```
pattern ──> parser ──> automaton ──> ambiguity search ──> attack ──> verdict
               │                                             │
               └────────> matcher (counts its steps) <───────┘
```

| File in `src/core` | Job |
| --- | --- |
| `parser.ts` | Turns the pattern into a tree, including JavaScript's legacy syntax |
| `charset.ts`, `alphabet.ts` | Character sets, case folding, and compression of the alphabet |
| `automaton.ts` | Builds an automaton that counts routes |
| `ambiguity.ts`, `graph.ts` | Finds loops that can read the same text in several ways |
| `matcher.ts` | A backtracking regex engine that counts and records its steps |
| `attack.ts` | Turns a finding into an input and measures how its cost grows |

The project has no runtime dependencies. Vite, Vitest and TypeScript are used for development only.

### 1. An automaton that counts

A backtracking engine is slow when the same text can be read along many routes and all of them fail. So the question is how fast the number of routes grows.

A textbook automaton cannot answer that, because it only records *whether* one state can follow another. In `(a*)*` the only state follows itself through the inner loop and through the outer loop, and a normal construction merges the two. This one is a Glushkov automaton whose transitions carry the *number* of ways, which here is 2.

### 2. Finding the growth

[Weber and Seidl (1991)](https://doi.org/10.1016/0304-3975(91)90381-B) showed that the shape of the automaton decides the growth:

- **Exponential**, if a state can return to itself in two different ways over the same text. To find this, two copies of the automaton walk in step, and Tarjan's algorithm looks for a cycle on which they separate and meet again.
- **Polynomial**, if one text can stay in a first loop, stay in a second loop, and also cross from the first to the second. This takes three copies.
- **Bounded** otherwise.

An unanchored search retries at every position. That is modelled as a loop in front of the pattern, which is how the Stack Overflow pattern `\s+$` is recognised as quadratic.

Two copies of an automaton over 65,536 characters would be too large to search, so characters that the pattern cannot tell apart are first merged into classes. `/[a-z]+\d/` only needs three. Comparing two sets then becomes a single bitwise AND.

### 3. Proving it with an input

Ambiguity alone is harmless: `/a+/` is ambiguous but matches at once. The tool therefore builds real inputs (a beginning, a part to repeat, and an ending that makes the match fail) and runs them through its own matcher. It reports a problem only if the step count grows as predicted.

The matcher exists because the browser's engine cannot be paused, limited or observed. It compiles the pattern to a small instruction set and uses its own stack, so heavy backtracking cannot overflow the call stack. Counting steps instead of milliseconds also makes the results the same on every machine.

## Tests

`npm test` runs 80 tests. The most useful ones compare independent implementations on thousands of random patterns, generated from a fixed seed:

- The **parser** accepts exactly the same patterns as the native `RegExp`.
- The **matcher** returns the same match and capture groups as the native `RegExp`, under seven combinations of flags.
- The **automaton** counts exactly as many routes as the matcher explores.
- Each **verdict** is checked against the matcher: attacks have to be slow, and patterns proved linear must stay fast on every short input tried.

These tests found real bugs during development, such as three pairs of Unicode letters that only fold together under the `u` flag.

## Known limits

- "No attack found" is not a proof of safety. Choosing the characters of an attack is a heuristic. In a check on 500 random patterns, it failed to find an existing attack for 3 of them.
- Backreferences and lookbehinds are run by the matcher, but the automaton does not model them. Such patterns are never reported as proved safe.
- Counted repetitions above 20 (fewer in very large patterns) are treated as endless.
- The degree of polynomial growth is measured at modest input lengths. For high degrees it comes out too low.
- The `v` flag and inline modifiers such as `(?i:...)` are not supported.
- "Linear" describes a backtracking engine. It says nothing about patterns that are slow for other reasons, such as very large counters.
- The verdicts are about JavaScript's syntax and rules. Other backtracking engines behave similarly, but not identically.

## Related work

- Weideman, van der Merwe, Berglund and Watson, [*Analyzing Matching Time Behavior of Backtracking Regular Expression Matchers by Using Ambiguity of NFA*](https://link.springer.com/10.1007/978-3-319-40946-7_27) (2016) applies the theory to regex engines.
- [recheck](https://makenowjust-labs.github.io/recheck/) is a mature ReDoS checker with an ESLint plugin. Use it to check a codebase. This project is about seeing and understanding the problem.

## License

[MIT](LICENSE)
