import { reactive, watch } from 'vue';

export const userToRoleMap = {
  admin_sys: 'admin',
  order_editor: 'editor',
  order_viewer: 'viewer'
};

export const roleToUserMap = {
  admin: 'admin_sys',
  editor: 'order_editor',
  viewer: 'order_viewer'
};

export const workflowUserToRoleMap = {
  order_operator: 'order_operator',
  order_manager_user: 'order_manager',
  finance_reviewer_user: 'finance_reviewer'
};

export const workflowRoleToUserMap = {
  order_operator: 'order_operator',
  order_manager: 'order_manager_user',
  finance_reviewer: 'finance_reviewer_user'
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
