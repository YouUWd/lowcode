import test from 'node:test';
import assert from 'node:assert/strict';
import { createScopedReadCache } from '../src/utils/scopedReadCache.js';
test('相同上下文和参数只读一次，角色、版本、刷新变化时隔离', async () => {
 let role='a',version=1,revision=0,n=0;
 const cache=createScopedReadCache(()=>[role,version,revision]);
 const call=()=>cache.get('read',[role,version],async()=>++n);
 assert.deepEqual(await Promise.all([call(),call()]),[1,1]);
 assert.equal(await call(),1);
 role='b';assert.equal(await call(),2);
 version=2;assert.equal(await call(),3);
 revision++;assert.equal(await call(),4);
});
test('失败可重试，旧请求失败不能清除新上下文的缓存', async () => {
 let context=1;const cache=createScopedReadCache(()=>context);
 let reject;const old=cache.get('read',[],()=>new Promise((_,r)=>{reject=r}));
 await Promise.resolve();context=2;
 const fresh=cache.get('read',[],async()=>42);reject(new Error('failed'));await assert.rejects(old);
 assert.equal(await fresh,42);assert.equal(await cache.get('read',[],async()=>99),42);
 cache.clear();await assert.rejects(cache.get('read',[],()=>Promise.reject(new Error('failed'))));
 assert.equal(await cache.get('read',[],async()=>7),7);
});
