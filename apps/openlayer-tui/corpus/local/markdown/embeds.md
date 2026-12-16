# Task-artifact fences and images

A task-artifact fence holds a path of the form `<repo>/.openlayer/tasks/<task-slug>/<file>`
(the shape real artifacts use). The task slug of this local corpus is `corpus-local`; the
file name resolves to `html/<file>` in this corpus.

```task-artifact
/home/dev/project/.openlayer/tasks/corpus-local/mockup-dashboard-grid.html
```

An image embedded through a fence:

```task-artifact
/home/dev/project/.openlayer/tasks/corpus-local/diagram-order-states.png
```

A fence pointing to a file that does not exist must show a clear placeholder:

```task-artifact
/home/dev/project/.openlayer/tasks/corpus-local/does-not-exist.html
```

A fence without a task path (unparseable reference):

```task-artifact
mockup-dashboard-grid.html
```

## Images

Relative image (an artifact of the task):

![Order state diagram](diagram-order-states.png)

Image with a title:

![Logo](logo.png "Synthetic logo")

Remote image:

![Remote](https://example.com/image.png)

Broken image reference:

![Missing](missing.png)

Inline HTML image:

<img src="diagram-order-states.png" alt="HTML image tag" width="200">

## Mermaid inline in markdown

```mermaid
flowchart LR
  A[Draft] --> B[Confirmed] --> C[Done]
```
