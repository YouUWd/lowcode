import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSelectedOptions, isCompleteRelationSelection } from '../src/utils/lazyOptions.js';

test('没有加载或候选结果不完整时仍保留已选项，不因截断删除', () => {
  const selected = [{ id: 3, name: '已选' }, { id: 250, name: '超出上限' }];
  assert.deepEqual(mergeSelectedOptions(selected, []), selected);
  assert.deepEqual(mergeSelectedOptions(selected, [{ id: '3', name: '重复' }, { id: 4, name: '未选' }]), [...selected, { id: 4, name: '未选' }]);
});
test('不可读取或没有标识的选项不能作为可编辑条目', () => {
  assert.deepEqual(mergeSelectedOptions([{ id: '***', name: 'masked' }, {}, null], [{ id: 1 }]), [{ id: 1 }]);
});

test('标识不可读取或缺失时不允许把不完整关联集合提交为完整替换', () => {
  assert.equal(isCompleteRelationSelection([{ id: 1 }, { id: 2 }]), true);
  assert.equal(isCompleteRelationSelection([]), true);
  assert.equal(isCompleteRelationSelection([{ id: 1 }, { id: '***' }]), false);
  assert.equal(isCompleteRelationSelection([{}]), false);
  assert.equal(isCompleteRelationSelection(null), false);
  assert.equal(isCompleteRelationSelection([], false), false);
});
