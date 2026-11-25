export interface LoginResult {
  code: string;
}

export interface RequestResult<T> {
  statusCode: number;
  data: T;
}

export type RequestMethod = "GET" | "POST" | "PUT" | "DELETE";
export interface RequestOptions<T> {
  url: string;
  method: RequestMethod;
  data?: unknown;
  header?: Record<string, string>;
  timeout?: number;
  success(result: RequestResult<T>): void;
  fail(error: unknown): void;
}

export interface WechatApi {
  login(options: {
    success(result: LoginResult): void;
    fail(error: unknown): void;
  }): void;
  request<T>(options: RequestOptions<T>): void;
}

export function createWechatGateway(api: WechatApi) {
  return {
    loginCode(): Promise<string> {
      return new Promise((resolve, reject) => api.login({
        success(result) {
          const code = result.code.trim();
          if (!code) {
            reject(new Error("微信登录未返回code"));
            return;
          }
          resolve(code);
        },
        fail: reject,
      }));
    },
    request<T>(url: string, method: RequestMethod, data?: unknown): Promise<RequestResult<T>> {
      return new Promise((resolve, reject) => api.request<T>({
        url,
        method,
        data,
        success: resolve,
        fail: reject,
      }));
    },
  };
}
