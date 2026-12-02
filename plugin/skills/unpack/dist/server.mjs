// src/shared/api.ts
var API = {
  init: "/api/init",
  events: "/api/events",
  threads: "/api/threads",
  turns: (threadId) => `/api/threads/${encodeURIComponent(threadId)}/turns`,
  sql: (threadId) => `/api/threads/${encodeURIComponent(threadId)}/sql`,
  cancel: (jobId) => `/api/jobs/${encodeURIComponent(jobId)}/cancel`,
  ack: (jobId) => `/api/jobs/${encodeURIComponent(jobId)}/ack`,
  diff: "/api/diff",
  return: "/api/return"
};

// src/server/main.ts
process.stderr.write(`unpack \u306E\u30B5\u30FC\u30D0\u30FC\u306F\u307E\u3060\u3042\u308A\u307E\u305B\u3093\uFF08${API.init} \u306F\u6BB53b\u3067\u4F5C\u308B\uFF09\u3002
`);
process.exitCode = 1;
