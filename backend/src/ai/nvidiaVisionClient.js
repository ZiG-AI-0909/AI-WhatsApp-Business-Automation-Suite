'use strict'

const axios = require('axios')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function visionConfig() {
  const key = process.env.NVIDIA_API_KEY || process.env.AI_API_KEY
  if (!key) {
    const error = new Error('NVIDIA free vision API is not configured. Set NVIDIA_API_KEY (or the existing AI_API_KEY) on the server.')
    error.code = 'NVIDIA_VISION_NOT_CONFIGURED'
    error.status = 503
    throw error
  }
  return {
    key,
    baseURL: process.env.NVIDIA_BASE_URL || process.env.AI_BASE_URL || 'https://integrate.api.nvidia.com/v1',
    model: process.env.NVIDIA_STRUCTURED_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  }
}

function retryable(error) {
  const status = error.response?.status
  return status === 408 || status === 425 || status === 429 || status >= 500 || !status
}

async function nvidiaVisionCompletion({ messages, maxTokens = 4096, timeoutMs = 90000, responseFormat = true, axiosClient = axios }) {
  const { key, baseURL, model } = visionConfig()
  const payload = {
    model,
    stream: false,
    temperature: 0.1,
    top_p: 1,
    max_tokens: maxTokens,
    messages,
    ...(responseFormat ? { response_format: { type: 'json_object' } } : {}),
  }
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await axiosClient.post(`${baseURL}/chat/completions`, payload, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', 'Content-Type': 'application/json' },
        timeout: timeoutMs,
      })
      const content = response.data?.choices?.[0]?.message?.content
      if (typeof content !== 'string' || !content.trim()) throw Object.assign(new Error('The NVIDIA vision model returned an empty response.'), { code: 'NVIDIA_VISION_EMPTY_RESPONSE' })
      return { content, raw: response.data, model }
    } catch (error) {
      lastError = error
      if (!retryable(error) || attempt === 2) break
      const retryAfter = Number(error.response?.headers?.['retry-after'])
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(10000, retryAfter * 1000) : 700 * (2 ** attempt))
    }
  }
  const providerStatus = lastError?.response?.status
  const message = providerStatus === 429
    ? 'NVIDIA free vision service is rate-limited right now. Wait a minute and retry.'
    : providerStatus
      ? `NVIDIA free vision service failed (HTTP ${providerStatus}). No production data was saved; retry later.`
      : `NVIDIA free vision service could not be reached. No production data was saved; retry later. ${lastError?.message || ''}`.trim()
  const error = new Error(message)
  error.code = providerStatus === 429 ? 'NVIDIA_VISION_RATE_LIMITED' : 'NVIDIA_VISION_UNAVAILABLE'
  error.status = providerStatus === 429 ? 429 : 503
  error.cause = lastError
  throw error
}

module.exports = { visionConfig, nvidiaVisionCompletion }
