// Stub for native .node binding loaders. ssh2 has try/catch fallbacks
// to pure-JS crypto, so we just make the require fail gracefully.
throw new Error('native binding not available in workers')
