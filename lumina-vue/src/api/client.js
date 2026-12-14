import axios from 'axios';

// API 基地址不再写死 localhost：
// - 默认走同源相对路径 /api，由 Vite dev server 代理到后端 (见 vite.config.js)；
// - 部署时可通过 VITE_API_BASE 环境变量指向独立后端地址。
const API_BASE = import.meta.env.VITE_API_BASE || '/api';

const client = axios.create({
  baseURL: API_BASE,
  timeout: 10000,
  headers: {
    'Content-Type': 'application/json',
  },
});

// Response Interceptor: Smart data extraction
client.interceptors.response.use(
  (response) => {
    const result = response.data;
    
    // Auto-extract 'data' field if present (compatible with standard NestJS wrappers if any)
    if (result && typeof result === 'object' && 'data' in result && Object.keys(result).length <= 3 && ('code' in result || 'message' in result || 'success' in result)) {
        return result.data;
    }
    
    return result;
  },
  (error) => {
    console.error('[API Error]', error.response || error.message);
    return Promise.reject(error);
  }
);

export default client;
