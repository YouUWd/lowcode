<template>
  <Teleport to="body">
    <Transition name="drawer">
      <div v-if="modelValue" class="fixed inset-0 z-50 flex justify-end">
        <!-- 背板 -->
        <div class="absolute inset-0 bg-black/30 backdrop-blur-[1px]" @click="$emit('update:modelValue', false)"></div>
        <!-- 抽屉 -->
        <div class="relative w-full max-w-xl h-full bg-surface shadow-2xl border-l border-outline-variant/30 flex flex-col animate-in slide-in-from-right duration-200">
          <div class="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between">
            <h3 class="text-sm font-bold text-on-surface flex items-center gap-2 font-headline">
              <ScrollText class="w-4 h-4 text-primary" /> 单据日志
            </h3>
            <button @click="$emit('update:modelValue', false)" class="p-1.5 rounded-lg text-on-surface-variant hover:bg-surface-container transition-colors cursor-pointer">
              <X class="w-4 h-4" />
            </button>
          </div>
          <!-- 分页签 -->
          <div class="px-5 pt-3 flex items-center gap-1 border-b border-outline-variant/20">
            <button
              v-for="t in tabs" :key="t.key"
              @click="activeTab = t.key"
              class="px-3 py-2 text-xs font-bold rounded-t-lg transition-colors cursor-pointer border-b-2 -mb-px"
              :class="activeTab === t.key ? 'text-primary border-primary' : 'text-on-surface-variant border-transparent hover:text-on-surface'"
            >{{ t.label }}</button>
          </div>
          <div class="flex-1 overflow-y-auto p-5">
            <ChangeDiff v-if="activeTab === 'diff'" :businessNo="businessNo" :role="role" />
            <VersionHistory v-else-if="activeTab === 'version'" :moduleId="moduleId" :recordId="recordId" :role="role" @restored="$emit('restored')" />
            <AuditLog v-else :moduleId="moduleId" :recordId="recordId" :role="role" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup>
import { ref } from 'vue';
import { ScrollText, X } from 'lucide-vue-next';
import ChangeDiff from './ChangeDiff.vue';
import VersionHistory from './VersionHistory.vue';
import AuditLog from './AuditLog.vue';

defineProps({
  modelValue: { type: Boolean, default: false },
  moduleId: { type: String, required: true },
  recordId: { type: [String, Number], default: null },
  role: { type: String, default: 'viewer' },
  businessNo: { type: String, default: '' },
});
defineEmits(['update:modelValue', 'restored']);

const tabs = [
  { key: 'diff', label: '变更对比' },
  { key: 'version', label: '版本历史' },
  { key: 'log', label: '操作日志' },
];
const activeTab = ref('log');
</script>

<style scoped>
.drawer-enter-active, .drawer-leave-active { transition: opacity 0.2s ease; }
.drawer-enter-from, .drawer-leave-to { opacity: 0; }
</style>
