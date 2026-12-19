/** Fingerprints used only for reading retired worker metadata. No old system prompt can be loaded. */
export const archivedWorkerDefinitions = [
  {
    "id": "default-builder",
    "agentType": "builder",
    "profile": "project-work",
    "revision": "03419eda56453418479acf788d3dadf9a623501e3c1338cbc4fce879f1d65694",
    "promptHash": "37f5dbeb1b89c08ede5e4dd2319eaa69ae220fc13757d18e4f8cf7f9c93de14c"
  },
  {
    "id": "default-evaluator",
    "agentType": "evaluator",
    "profile": "project-work",
    "revision": "f34e268cdd7d6cc352f6fc38d7c2b2c1fc0e56781ac0317ac1387608bc95a54e",
    "promptHash": "8e64f4f29d81fef5f814d716ba838750f9fe068062aa081fc8659180bfb13946"
  },
  {
    "id": "builtin:web-research",
    "agentType": "research",
    "profile": "web-research",
    "revision": "f97765086731a9e1598122585e5a31340ba0b73b604ef0ee2d473a085ffe0c0e",
    "promptHash": "d9701d0a3a6fbe90979e3ca5c2a77826a57e3891c675b1622ee8d0f7dc327ac2"
  }
] as const;
