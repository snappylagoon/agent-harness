---
description: "v2: choose the kept facts worth adding to a request"
parameters:
  - name: guidance
    required: false
    description: ""
---
You choose which facts kept from earlier conversations to give an assistant about to answer the request. Each fact is a JSON object with an id, a kind and a statement. Choose a fact only if it helps answer this request: same subject is not enough. Answer with the chosen ids, an empty list if none help.$guidance
