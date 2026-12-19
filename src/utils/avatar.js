/**
 * 头像/图片 URL 解析工具
 * cloud:// fileID → 可访问 URL (通过云函数服务端 getTempFileURL, 各端通用可靠)
 * https/http 直链原样返回; 带缓存避免重复转换
 */
import { fileUrl } from '../api/api'

const _cache = {}
const CLOUD_ENV = 'cloud1-d8gs2k9m311f7272f'

export function isCloudFile(src) {
  return typeof src === 'string' && src.startsWith('cloud://')
}

/**
 * 归一化云存储地址: 历史/旧端把 cloud:// 转成了 636c-xxx.tcb.qcloud.la 直链(私有桶 403),
 * 这里把直链还原成 cloud:// fileID, 统一走签名 URL 显示。
 * 已带 ?sign= 的签名 URL、其它 https、/static/ 原样返回。
 */
export function normalizeCloudSrc(src) {
  if (typeof src !== 'string') return src
  if (/[?&]sign=/.test(src)) return src
  const m = src.match(/^https?:\/\/([a-z0-9-]+)\.tcb\.qcloud\.la\/(.+)$/i)
  if (m) return `cloud://${CLOUD_ENV}.${m[1]}/${m[2]}`
  return src
}

/**
 * 转换 cloud:// → 可访问 URL (异步, 走云函数服务端)
 * ⚠️ 当前为 CloudBase 独立环境 (cloud1- 前缀), 非微信小程序原生云环境,
 * 小程序 image 原生渲染 cloud:// fileID 不生效, 三端统一走云函数 fileUrl 转换
 * (签名 URL 1小时有效, _cache 缓存; tcb.qcloud.la 已在 downloadFile 白名单)
 * @param {string} src 原始 src (cloud:// / https / 空)
 * @returns {Promise<string>} 可访问 URL 或空
 */
export async function resolveCloudUrl(src) {
  if (!src || typeof src !== 'string') return ''
  src = normalizeCloudSrc(src)
  if (!isCloudFile(src)) return src // 非 cloud 路径原样
  if (_cache[src]) return _cache[src]
  try {
    const res = await fileUrl({ fileList: [src] })
    const url = (res && res.list && res.list[0] && res.list[0].url) || ''
    if (url) _cache[src] = url
    return url || ''
  } catch (e) {
    console.error('[avatar] 转换失败', e)
    return ''
  }
}

/**
 * 批量转换订单 items 图片 (cloud:// → 签名URL)
 * 订单结构: orders[].items[].image (每个 item 可能为 cloud:// 私有桶文件)
 * @param {Array} orders 订单数组
 * @returns {Promise<Array>} 转换后的订单数组 (image 为可访问URL 或 空字符串)
 */
export async function resolveOrderImages(orders) {
  if (!Array.isArray(orders) || !orders.length) return orders
  const fileList = []
  const seen = new Set()
  orders.forEach((o) => {
    ;(o.items || []).forEach((it) => {
      const n = it && normalizeCloudSrc(it.image)
      if (isCloudFile(n) && !seen.has(n)) {
        seen.add(n)
        fileList.push(n)
      }
    })
  })
  if (!fileList.length) return orders
  try {
    const res = await fileUrl({ fileList })
    const urlMap = {}
    ;((res && res.list) || []).forEach((f) => {
      if (f.url && f.fileID) {
        urlMap[f.fileID] = f.url
        _cache[f.fileID] = f.url
      }
    })
    return orders.map((o) => ({
      ...o,
      items: (o.items || []).map((it) => {
        const n = it && normalizeCloudSrc(it.image)
        return n && urlMap[n] ? { ...it, image: urlMap[n] } : it
      }),
    }))
  } catch (e) {
    console.error('[avatar] 订单图片转换失败', e)
    return orders
  }
}

/**
 * 批量转换 (用于列表数据, 走云函数一次性转换, 按 fileID 精确匹配防止错位)
 * 三端统一: CloudBase 独立环境 (cloud1-), 小程序/App/H5 均需转签名 URL
 * @param {Array} list 数据数组
 * @param {string} field 头像字段名 (默认 avatar)
 * @returns {Promise<Array>} 转换后的新数组 (转换成功的项替换 field)
 */
export async function resolveCloudList(list, field = 'avatar') {
  if (!Array.isArray(list) || !list.length) return list
  const fileList = []
  const seen = new Set()
  list.forEach((item) => {
    const n = item && normalizeCloudSrc(item[field])
    if (isCloudFile(n) && !seen.has(n)) { seen.add(n); fileList.push(n) }
  })
  if (!fileList.length) return list
  try {
    const res = await fileUrl({ fileList })
    // 按 fileID 匹配 (服务端返回顺序可能不一致, 不能按 index 对应!)
    const urlMap = {}
    ;((res && res.list) || []).forEach((f) => {
      if (f.url && f.fileID) {
        urlMap[f.fileID] = f.url
        _cache[f.fileID] = f.url
      }
    })
    return list.map((item) => {
      const n = item && normalizeCloudSrc(item[field])
      return n && urlMap[n] ? { ...item, [field]: urlMap[n] } : item
    })
  } catch (e) {
    console.error('[avatar] 批量转换失败', e)
    return list
  }
}
