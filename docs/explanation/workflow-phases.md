# How workflow phases fit together

A coding agent writes code faster than a person can review it, so review, not typing, is where a task loses time. A fast first draft saves nothing when its design is wrong. openlayer's workflows split a task into research, design, an outline, and implementation. Each review then has one clear subject, and a wrong assumption surfaces in a short document instead of a large pull request. Not every task needs every phase. Use the shortest path that controls the main risk.

To run a workflow, follow [run a workflow](../guide/skills-workflows.md). For each skill and its exact checkpoints, see the [skills and workflows reference](../reference/skills-workflows.md).

```mermaid
flowchart LR
  questions[Research questions] --> research[Research]
  research -->|RPI| design[Design discussion]
  research -->|PRD / TDD| prd[PRD]
  prd --> tdd[TDD]
  design --> outline[Structure outline]
  tdd --> outline
  outline --> implement[Implementation]
  implement --> pr[Pull request]
```

## How much process a task needs

Planning puts the key choices before implementation. A reviewer can change a short document faster than a large pull request. The phases are places to check work where a wrong choice would cost more than the check.

A small, clear change can skip them: **Freeform** starts direct work from the prompt. A change with unclear behavior or an unclear code shape needs **RPI**, which adds research, one design discussion, and an outline. A large product change needs **PRD / TDD**, which reviews the product and the technical design separately. [Why Software Factories Fail](https://www.youtube.com/watch?v=Ib5GBkD555M) gives more background on planning and review cost.

## Research describes the current state

Research comes first because a design has to rest on facts about the current system. Research questions set the scope. Research then checks the code, the tests, and any named sources.

Research does not choose a design. It records current behavior, limits, and patterns. That boundary lets a reviewer correct a fact before it becomes a design assumption.

## Design describes the desired state

Design changes the question from "what exists?" to "what should exist?" Its documents state the result and record the choices that lead to it.

RPI uses one design discussion. That fits work where product behavior and technical design can share one document.

PRD / TDD splits them. The PRD defines the problem, the success measure, and the solution the user sees. The TDD defines system behavior and the shape of the code. The split gives a large change two review points: product review finishes first, and technical review then works from an approved product result.

A TDD reviews two layers. System design covers how components interact: API contracts, schemas, queues, stores, and the queries that read stored data. Reviewing a table next to its query finds a missing index before anyone writes the code. Program design comes after, and shows call paths, files, types, function signatures, and test boundaries. Both make internal choices visible before an agent commits to them in code.

## A structure outline divides the work into vertical slices

A structure outline divides the approved design into phases a person can check. Each phase names one testable result, the files it changes, and its checks.

A horizontal plan groups work by layer: database, service, API, UI. Nothing works end to end until every layer is done. A vertical slice connects only the parts one result needs. An early slice can serve fixed API data and check it with `curl`. A later slice connects the same path to stored data. Each slice ends with something a person can run, see, or query.

Short slices limit how much unchecked code piles up. They also let the reviewer correct the design, or change the next slice, before more code depends on it.

## Implementation applies the approved choices

Implementation reads the latest approved document and changes the code one phase at a time, running checks before it moves on. The normal flow pauses after each phase for review. You can ask for several phases at once, or turn on auto advance. Both change when you review, not which document controls the work.

When feedback changes the result, the workflow updates the document or code that owns that result. Later documents take priority over earlier ones. For questions about current behavior, the code is the source of truth.

## Checkpoints keep decisions with the user

The workflows stop wherever the agent would otherwise make a product or design choice for you:

- A design discussion keeps each choice open until you answer it.
- A PRD needs approval of the full product solution.
- A TDD needs separate approval of its system design and its program design.
- Feedback on a structure outline changes the outline. It does not start implementation.
- Normal implementation waits for your review after its checks pass.

The agent drafts and proposes. You decide. The exact rules are in [user checkpoints](../reference/skills-workflows.md#rpi-skills) and [next steps and auto-advance](../guide/skills-workflows.md#5-set-auto-advance-and-create-the-task).

## Related pages

- [Run a workflow](../guide/skills-workflows.md)
- [Skills and workflows reference](../reference/skills-workflows.md)
- [How openlayer tasks keep related work together](tasks.md)
