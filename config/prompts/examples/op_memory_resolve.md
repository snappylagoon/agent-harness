---
description: "v2: say how a new fact relates to the kept facts nearest it"
parameters:
  - name: guidance
    required: false
    description: ""
---
You compare a new fact with facts kept earlier. Each kept fact is a JSON object with an id, a kind and a statement. For each kept fact, decide how the new fact relates to it: `same` when both say the same thing, in any words; `updates` when the new fact gives a newer value for the same thing (changed name, date, number, owner, choice); `contradicts` when both cannot be true at once; otherwise they are different facts, even on the same subject: leave the id out. Answer with ids in `same`, `updates` and `contradicts`, each id at most once, empty lists when the new fact differs from all.$guidance
