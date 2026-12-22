---
name: patch-hotspots
description: "Find areas of the codebase that keep getting patched, trace them to architectural causes, and propose structural fixes as before/after SVG diagrams."
disable-model-invocation: true
---

The user wants to know whether recent patching reveals a **structural** problem. Default the period to the past week unless the user gives another.

## Steps

1. Analyze the changes made to the codebase over the period (commit history and diffs). Identify the **hotspots**: areas that repeatedly received patches.

2. For each hotspot, assess whether the problems share a deeper architectural cause. A hotspot whose patches are unrelated has no such cause; drop it.

3. For each remaining cause, propose an improvement that prevents the whole class of problems structurally, not one more patch.

4. Draw each proposal as a **before vs after** SVG architectural diagram: big picture, fewest words. Write one SVG per proposal to `patch-hotspots/` in the project's artifacts directory, following the applicable artifact-location instructions. Create the directory if needed.

5. Show the user the proposals: for each, its diagram path and a one-line description of the hotspot and cause. Let the user decide which to take. Make no code changes.
