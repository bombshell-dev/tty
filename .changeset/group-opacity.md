---
'@bomb.sh/tty': minor
---

Add `opacity` to `open()`. An element below opacity 1 draws with everything inside it as one group, then composites the group over the cells beneath, so overlapping boxes in the group fade together instead of showing each other through. Nested groups multiply, floating elements carry their groups' opacity, and a render past the group storage reports `OPACITY_CAPACITY_EXCEEDED` and draws that group at full opacity.
