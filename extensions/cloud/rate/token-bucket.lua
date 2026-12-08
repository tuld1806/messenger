-- Single-instance Redis: compute every bucket before mutating any bucket.
local parts = redis.call('TIME')
local now = tonumber(parts[1]) * 1000 + tonumber(parts[2]) / 1000
local cost = tonumber(ARGV[1])
local values, wait = {}, 0
for i, key in ipairs(KEYS) do
  local rate, burst = tonumber(ARGV[2*i]), tonumber(ARGV[2*i+1])
  local previous = redis.call('HMGET', key, 'tokens', 'updated')
  local tokens, updated = tonumber(previous[1]) or burst, tonumber(previous[2]) or now
  tokens = math.min(burst, tokens + math.max(0, now-updated) * rate / 1000)
  values[i] = {tokens=tokens, rate=rate, burst=burst}
  wait = math.max(wait, (cost-tokens) / rate * 1000)
end
if wait > 0 then return {0, math.ceil(wait)} end
for i, key in ipairs(KEYS) do
  redis.call('HSET', key, 'tokens', values[i].tokens-cost, 'updated', now)
  redis.call('PEXPIRE', key, math.ceil(values[i].burst / values[i].rate * 1000) + 1000)
end
return {1, 0}
