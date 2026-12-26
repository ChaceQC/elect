import { QueryClient } from '@tanstack/react-query'
import { ApiError } from '../api/client.js'

export function createQueryClient() {
  return new QueryClient({ defaultOptions: {
    queries: {
      staleTime: 30_000, gcTime: 300_000, refetchOnWindowFocus: false,
      retry: (failures, error) => failures < 2 && error instanceof ApiError && error.retryable &&
        [0, 429, 502, 503, 504].includes(error.status),
      retryDelay: (attempt, error) => error instanceof ApiError && error.retryAfterSeconds !== null
        ? error.retryAfterSeconds * 1000 : Math.min(1000 * 2 ** attempt, 10_000),
    },
    mutations: { retry: false },
  } })
}

/** @param {QueryClient} cache @param {string|undefined} userId @param {readonly string[]} prefixes */
export function refreshQueryPrefixes(cache, userId, prefixes) {
  for (const prefix of prefixes) {
    const queryKey = [prefix, userId]
    // 首次加载（data 仍为 undefined）期间，TanStack Query 的 invalidateQueries 不会中止在途请求；
    // 先同步取消尚未落地的首拉请求再失效，避免写操作前的旧读响应覆盖最新数据。
    void cache.cancelQueries({
      queryKey,
      predicate: query => query.state.data === undefined && query.state.fetchStatus !== 'idle',
    })
    void cache.invalidateQueries({ queryKey })
  }
}
