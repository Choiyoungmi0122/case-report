/**
 * 가입·로그인 시도 횟수 제한(메모리). 서버 한 대로 도는 구조라 메모리로 충분하다.
 * 서버를 다시 띄우면 지워진다. 터널·프록시 뒤에서는 IP 가 다 같게 보이므로 이메일을 기준으로 센다.
 */
const buckets = new Map<string, number[]>();

export function tooManyAttempts(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const recent = (buckets.get(key) || []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) {
    buckets.set(key, recent);
    return true;
  }
  recent.push(now);
  buckets.set(key, recent);
  if (buckets.size > 5000) {
    for (const [bucketKey, times] of buckets) {
      if (times.every((time) => now - time >= windowMs)) buckets.delete(bucketKey);
    }
  }
  return false;
}

export function __resetRateLimitsForTests() {
  buckets.clear();
}
