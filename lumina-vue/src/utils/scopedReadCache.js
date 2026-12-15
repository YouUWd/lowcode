/** 仅缓存当前视图的读取结果；失败不缓存，作用域失效后旧请求不能填充新缓存。 */
export function createScopedReadCache(context) {
  let generationKey;
  let cache = new Map();
  const get = (operation, args, load) => {
    const current = JSON.stringify(context());
    if (current !== generationKey) { generationKey = current; cache = new Map(); }
    const key = JSON.stringify([operation, args]);
    if (cache.has(key)) return cache.get(key);
    const currentCache = cache;
    const promise = Promise.resolve().then(load).catch(error => {
      if (currentCache.get(key) === promise) currentCache.delete(key);
      throw error;
    });
    currentCache.set(key, promise);
    return promise;
  };
  return { get, clear: () => { generationKey = undefined; cache = new Map(); } };
}
