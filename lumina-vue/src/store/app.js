import { reactive, watch } from 'vue';
import {
  userToRoleMap,
  roleToUserMap,
  workflowUserToRoleMap,
  workflowRoleToUserMap,
} from '../config/identity';

// 身份名录统一维护在 config/identity.js，这里仅做转发导出以兼容既有调用方
export {
  userToRoleMap,
  roleToUserMap,
  workflowUserToRoleMap,
  workflowRoleToUserMap,
};

export const appState = reactive({
  currentView: 'list',
  loading: false,
  workflowViewMode: 'list',
  sidebarCollapsed: localStorage.getItem('sidebar_collapsed') === 'true', // Retrieve from localStorage
  
  // Simulated identity states:
  simulationMode: 'role', // 'role' | 'user'
  currentUserRole: 'admin',
  currentUser: 'admin_sys',
  currentWorkflowRole: 'admin',
  currentWorkflowUser: 'admin_sys',
  
  // Global event to trigger reload
  refreshTrigger: 0
});

// Watch and persist sidebar collapsed state to localStorage
watch(
  () => appState.sidebarCollapsed,
  (newVal) => {
    localStorage.setItem('sidebar_collapsed', newVal ? 'true' : 'false');
  }
);

export const setView = (view) => {
  appState.currentView = view;
};

export const setLoading = (val) => {
  appState.loading = val;
};

export const selectRole = (roleVal) => {
  appState.currentUserRole = roleVal;
  appState.currentUser = roleToUserMap[roleVal] || 'admin_sys';
  appState.refreshTrigger++;
};

export const selectUser = (userVal) => {
  appState.currentUser = userVal;
  appState.currentUserRole = userToRoleMap[userVal] || 'admin';
  appState.refreshTrigger++;
};

export const selectWorkflowRole = (roleVal) => {
  appState.currentWorkflowRole = roleVal;
  appState.currentWorkflowUser = workflowRoleToUserMap[roleVal] || 'admin_sys';
  appState.refreshTrigger++;
};

export const selectWorkflowUser = (userVal) => {
  appState.currentWorkflowUser = userVal;
  appState.currentWorkflowRole = workflowUserToRoleMap[userVal] || 'admin';
  appState.refreshTrigger++;
};
