/**
 * 道元易学 · API 层
 *
 * 数据源: CloudBase 云函数 dy-api
 *   - H5 / App: HTTP 网关直调 (无需登录态, 三端统一)
 *   - 微信小程序: wx.cloud.callFunction (免域名配置)
 * 本地 mock 保留在 mock.js, 通过 __USE_MOCK__ 可随时回退
 */
import mock from './mock'
import { getCallableFunction } from './cloudbase'
import { staticUrl } from '../utils/static-url'

const __USE_MOCK__ = false

/* 当前运行端标识 (2026-09-05): 写入订单 platform 字段, 用于渠道分析 + 物流通道判断
   uni.getSystemInfoSync().uniPlatform 返回 app / web / mp-weixin 等;
   web 统一记为 h5 便于阅读; 取不到则回退条件编译常量, 再兜底 unknown */
function platformTag() {
  try {
    const info = uni.getSystemInfoSync && uni.getSystemInfoSync()
    const p = (info && (info.uniPlatform || info.platform)) || ''
    if (p) return String(p) === 'web' ? 'h5' : String(p)
  } catch (e) { /* 忽略, 走兜底 */ }
  // #ifdef MP-WEIXIN
  return 'mp-weixin'
  // #endif
  // #ifdef MP-TOUTIAO
  return 'mp-toutiao'
  // #endif
  // #ifdef H5
  return 'h5'
  // #endif
  // #ifdef APP-PLUS
  return 'app'
  // #endif
  return 'unknown'
}
const FN_NAME = 'dy-api'
const API_BASE = 'https://cloud1-d8gs2k9m311f7272f-1464523137.ap-shanghai.app.tcloudbase.com/dy-api'

/** 模拟网络延迟 (mock 模式) */
function delay(ms = 150) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/* ============ 数据源 ============ */

/**
 * 调用 CloudBase 云函数 dy-api
 * 统一响应: { status, data, msg }
 */
async function _callFunction(action, data = {}, opts = {}) {
  // #ifdef MP-WEIXIN
  // 微信小程序: 走 wx.cloud.callFunction (已绑定环境)
  // 注意: 不能用动态 import() —— 微信小程序不支持, 编译产物会变成 await 字符串导致运行时报错
  try {
    const fn = await getCallableFunction()
    if (!fn) throw new Error('云服务未初始化')
    const res = await fn(FN_NAME, { action, data })
    if (res && res.status === 200) return res.data
    throw new Error((res && res.msg) || '服务异常')
  } catch (e) {
    throw e
  }
  // #endif

  // #ifndef MP-WEIXIN
  // H5 / App: HTTP 网关直调
  // timeout 可被调用方覆盖(如搬运大视频到 C/OSS 需较长时间, 默认 15s 会触发 request:fail timeout)
  return new Promise((resolve, reject) => {
    uni.request({
      url: API_BASE,
      method: 'POST',
      data: { action, data },
      timeout: opts.timeout || 15000,
      success: (res) => {
        if (res.data && res.data.status === 200) {
          resolve(res.data.data)
        } else {
          reject(new Error((res.data && res.data.msg) || `服务异常(${res.statusCode})`))
        }
      },
      fail: (err) => reject(new Error('网络请求失败: ' + (err.errMsg || ''))),
    })
  })
  // #endif
}

function _fromMock(fn) {
  return async (...args) => {
    await delay()
    return fn(...args)
  }
}

/* ============ 商品 ============ */

/* 商品图片路径规范化: 后台商品常用 /static/placeholder/xxx.png 占位图
   H5 部署在 /h5/ 子路径, 绝对路径 /static/ 会 404 → 统一换成云托管完整 URL
   (cloud:// 与 http(s) 原样保留, 由各自的签名/直连机制处理) */
/* 云存储地址归一化: 旧端/历史数据把 cloud:// 转成 636c-xxx.tcb.qcloud.la 直链(私有桶 403),
   还原成 cloud:// fileID 后才能走签名 URL 显示; 已签名 URL(?sign=)原样保留 */
const CLOUD_ENV = 'cloud1-d8gs2k9m311f7272f'
function _normCloudSrc(u) {
  if (typeof u !== 'string') return u
  if (/[?&]sign=/.test(u)) return u
  const m = u.match(/^https?:\/\/([a-z0-9-]+)\.tcb\.qcloud\.la\/(.+)$/i)
  if (m) return `cloud://${CLOUD_ENV}.${m[1]}/${m[2]}`
  return u
}
function _fixImg(u) {
  if (!u || typeof u !== 'string') return ''
  u = _normCloudSrc(u)
  if (/^(https?:|cloud:|data:|blob:)/.test(u)) return u
  if (u.startsWith('/static/') || u.startsWith('static/')) return staticUrl(u)
  return u
}
/* 商品图片 cloud:// → 签名 URL (云存储桶私有读, 直连 636c CDN 一律 403)
   只做"显示用"转换: 原始值仍放在 _rawImages, 购物车/订单/足迹/收藏入库必须取原始值,
   否则会把会过期的临时签名 URL 写进数据库 */
async function _resolveCloudImgs(list) {
  const need = [...new Set((list || []).filter((u) => typeof u === 'string' && u.startsWith('cloud://')))]
  if (!need.length) return {}
  try {
    const res = await fileUrl({ fileList: need })
    const map = {}
    ;((res && res.list) || []).forEach((f) => {
      if (f.url && f.fileID) map[f.fileID] = f.url
    })
    return map
  } catch (e) {
    return {}
  }
}
/* 收集单个商品里所有 cloud:// 图片 (先做 /static/ 路径规范化) */
function _collectProductCloud(p, out) {
  if (!p || typeof p !== 'object') return
  const arr = []
  if (Array.isArray(p.images)) p.images.forEach((u) => arr.push(_fixImg(u)))
  if (p.image) arr.push(_fixImg(p.image))
  arr.forEach((u) => {
    if (typeof u === 'string' && u.startsWith('cloud://')) out.push(u)
  })
}
/* 把一次转换结果套到商品上: images/image 换成可显示 URL, 原始值保留在 _rawImages/_rawImage */
function _applyProductFix(p, map) {
  if (!p || typeof p !== 'object') return p
  const rawImages = Array.isArray(p.images) ? p.images.map(_fixImg) : p.images
  const rawImage = p.image ? _fixImg(p.image) : p.image
  const cover = p.cover ? _fixImg(p.cover) : p.cover
  const images = Array.isArray(rawImages) ? rawImages.map((u) => map[u] || u) : rawImages
  const image = rawImage && map[rawImage] ? map[rawImage] : rawImage
  return { ...p, images, image, cover, _rawImages: rawImages, _rawImage: rawImage }
}
async function _fixProduct(p) {
  if (!p || typeof p !== 'object') return p
  const need = []
  _collectProductCloud(p, need)
  const map = await _resolveCloudImgs(need)
  return _applyProductFix(p, map)
}
async function _fixProductList(res) {
  const applyList = async (list) => {
    const need = []
    list.forEach((p) => _collectProductCloud(p, need))
    const map = await _resolveCloudImgs(need)
    return list.map((p) => _applyProductFix(p, map))
  }
  if (Array.isArray(res)) return applyList(res)
  if (res && Array.isArray(res.data)) return { ...res, data: await applyList(res.data) }
  if (res && Array.isArray(res.list)) return { ...res, list: await applyList(res.list) }
  return res
}

export const getCategories = () =>
  __USE_MOCK__ ? _fromMock(() => mock.categories)() : _callFunction('categories.list')

export const getProducts = (params = {}) =>
  __USE_MOCK__
    ? _fromMock(() => mock.products)()
    : _callFunction('products.list', params).then(_fixProductList)

export const getProduct = (id) =>
  __USE_MOCK__
    ? _fromMock(() => mock.products.find((p) => p.id === Number(id)) || null)()
    : _callFunction('products.detail', { id }).then(_fixProduct)

/* ============ 课程 ============ */

export const getCourseCategories = () =>
  __USE_MOCK__ ? _fromMock(() => mock.courseCategories)() : _callFunction('courseCategories.list')

export const getCourses = (params = {}) =>
  __USE_MOCK__ ? _fromMock(() => mock.courses)() : _callFunction('courses.list', params)

export const teacherInfo = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ intro: '' }))() : _callFunction('teacher.info', data)
export const getCourse = (id) =>
  __USE_MOCK__ ? _fromMock(() => mock.courses.find((c) => c.id === Number(id)) || null)() : _callFunction('courses.detail', { id })

/* ============ 动态 ============ */

export const getMoments = () =>
  __USE_MOCK__ ? _fromMock(() => mock.moments)() : _callFunction('moments.list')

export const getComments = (data) =>
  __USE_MOCK__ ? _fromMock(() => [])() : _callFunction('comments.list', data)
export const deleteOwnMoment = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ deleted: true }))() : _callFunction('moments.deleteOwn', data)
export const addComment = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ id: Date.now() }))() : _callFunction('comments.add', data)
export const publishMoment = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ id: Date.now(), ...data, likes: 0, comments: 0 }))() : _callFunction('moments.publish', data)

/* ============ 直播 ============ */

export const getLiveStreams = () =>
  __USE_MOCK__ ? _fromMock(() => mock.liveStreams)() : _callFunction('live.list')

export const bookLive = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ id: data.live_id, booked: true }))() : _callFunction('live.book', data)

export const getMyBookings = (data) =>
  __USE_MOCK__ ? _fromMock(() => [])() : _callFunction('live.myBookings', data)

/* ============ 我的课程 ============ */

export const buyCourse = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ bought: true }))() : _callFunction('course.buy', data)

export const getMyCourses = (data) =>
  __USE_MOCK__ ? _fromMock(() => mock.courses.slice(0, 2))() : _callFunction('course.mine', data)

export const favoriteCourse = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('course.favorite', data)

export const updateCourseProgress = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('course.progress', data)

/* ============ 优惠券 ============ */

export const getCoupons = () =>
  __USE_MOCK__ ? _fromMock(() => mock.coupons)() : _callFunction('coupons.list')

/* ============ 用户 ============ */

export const login = (params) =>
  __USE_MOCK__
    ? (async () => {
        await delay()
        const u = mock.demoUsers.find((x) => x.phone === params.phone && x.password === params.password)
        if (!u) throw new Error('手机号或密码不正确')
        return { ...u }
      })()
    : _callFunction('user.login', params)

export const register = (params) =>
  __USE_MOCK__
    ? (async () => {
        await delay()
        if (mock.demoUsers.some((u) => u.phone === params.phone)) throw new Error('该手机号已注册')
        return { uid: Date.now() % 100000, nickname: `道友${String(params.phone).slice(-4)}`, phone: params.phone, vip_level: 0, balance: '0.00', role: 'user', invite_code: 'DY8888' }
      })()
    : _callFunction('user.register', params)

/* 发送验证码 (注册/找回密码) */
export const sendVerifyCode = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ sent: true }))() : _callFunction('auth.sendCode', params)

/* 忘记密码: 验证码校验后重置密码 */
export const resetPassword = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('auth.resetPassword', params)

export const updatePhone = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('user.updatePhone', params)
export const bindWechat = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('user.bindWechat', params)
export const updateEmail = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('user.updateEmail', params)
export const unbindAccount = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('user.unbindAccount', params)
export const setPassword = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ kicked: false }))() : _callFunction('user.setPassword', params)

/* 单点在线心跳: 令牌不一致返回 { kicked: true } → 前端强制下线 */
export const heartbeat = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ kicked: false }))() : _callFunction('user.heartbeat', params)

export const checkUpdate = () =>
  __USE_MOCK__
    ? _fromMock(() => ({ latest: '1.0.0', versionCode: 100, url: '', changelog: '', force: false }))()
    : _callFunction('app.checkUpdate')

/* ============ 订单 (云函数: 以 order_no 标识) ============ */

/* 下单统一入口: 自动注入 platform 来源端标记, 各业务页无需各自传 */
export const createOrder = (params) =>
  __USE_MOCK__
    ? (async () => {
        await delay(400)
        return { order_no: `DY${Date.now()}`, status: '待付款', total_price: params.total_price, items: params.items, pay_method: params.pay_method, address: params.address, created_at: '刚刚' }
      })()
    : _callFunction('order.create', { ...params, platform: platformTag() })

export const getOrders = (params = {}) =>
  __USE_MOCK__ ? _fromMock(() => [])() : _callFunction('order.list', params)

export const getOrder = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => null)() : _callFunction('order.detail', { order_no: orderNo })

export const payOrder = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('order.pay', { order_no: orderNo })

/* 物流轨迹查询 (快递鸟; 用户在订单详情查看物流) */
export const getOrderLogistics = (orderNo, uid) =>
  __USE_MOCK__ ? _fromMock(() => ({}))() : _callFunction('order.logistics', { order_no: orderNo, uid: uid || '' })

/* 微信支付统一下单 (小程序云开发支付, 返回 wx.requestPayment 参数) */
export const wxpayPrepay = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => ({ payment: null }))() : _callFunction('order.wxpay', { order_no: orderNo })

/* H5 支付统一下单 (非小程序端, 返回 h5_url 微信收银台) */
export const wxpayH5 = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => ({ h5_url: '' }))() : _callFunction('pay.wxpayH5', { order_no: orderNo })

/* Native 扫码支付统一下单 (PC 端, 返回 code_url 渲染二维码) */
export const wxpayNative = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => ({ code_url: '' }))() : _callFunction('pay.wxpayNative', { order_no: orderNo })

/* 主动查单同步 (兜底): 查询微信侧订单支付状态并同步本地订单 (回调丢失时恢复) */
export const wxpayQuerySync = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => ({ status: '待付款' }))() : _callFunction('pay.querySync', { order_no: orderNo })

/* App 端微信支付: 生成小程序 URL Scheme (唤起微信小程序完成支付) */
export const wxmpScheme = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => ({ openlink: '' }))() : _callFunction('pay.wxmpScheme', { order_no: orderNo })

/* ============ 收货地址 ============ */
export const getAddresses = (params) =>
  __USE_MOCK__ ? _fromMock(() => [])() : _callFunction('address.list', params)

export const addAddress = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ ...data, _id: 'mock' }))() : _callFunction('address.add', data)

export const deleteAddress = (id) =>
  __USE_MOCK__ ? _fromMock(() => ({ deleted: true }))() : _callFunction('address.delete', { id })

/* 拉起微信支付 (仅小程序端, 由调用方判断平台) */
export function wxRequestPayment(payment) {
  return new Promise((resolve, reject) => {
    uni.requestPayment({
      provider: 'wxpay',
      timeStamp: payment.timeStamp,
      nonceStr: payment.nonceStr,
      package: payment.package,
      signType: payment.signType,
      paySign: payment.paySign,
      success: (res) => resolve(res),
      fail: (err) => {
        const msg = (err && err.errMsg) || ''
        // 用户取消支付(小程序/App 点"取消"): errMsg 含 "cancel" → 提示"支付取消"而非"支付失败"
        if (/cancel/i.test(msg)) {
          const e = new Error('支付取消')
          e.isCancel = true
          reject(e)
        } else {
          reject(new Error(msg || '支付失败'))
        }
      },
    })
  })
}

/* ============ 微信第三方平台 · 小程序扫码接管 ============ */
export const wxmpGetAuthUrl = (data) => _callFunction('wxmp.getAuthUrl', data)
export const wxmpListBound = () => _callFunction('wxmp.listBound', {})
export const wxmpGetExperienceQr = (data) => _callFunction('wxmp.getExperienceQr', data)
export const wxmpUploadCode = (data) => _callFunction('wxmp.uploadCode', data)
export const wxmpSubmitAudit = (data) => _callFunction('wxmp.submitAudit', data)
export const wxmpRelease = (data) => _callFunction('wxmp.release', data)

export const confirmOrder = (orderNo) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('order.confirm', { order_no: orderNo })
export const cancelOrder = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ updated: true }))() : _callFunction('order.cancel', data)
export const courseRefund = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ refunded: true }))() : _callFunction('order.courseRefund', data)
export const deleteOrder = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ deleted: true }))() : _callFunction('order.delete', data)
export const unlockTool = (data) =>
  __USE_MOCK__ ? _fromMock(() => ({ order_no: `TL${Date.now()}` }))() : _callFunction('tool.unlock', { ...data, platform: platformTag() })

/* ============ 后台管理 (需 role=admin) ============ */

/** 读取本地登录用户信息, 附加到管理请求 (opUid/opRole=操作者, 业务 uid 保留原样) */
function _adminAuth(data = {}) {
  let user = null
  try {
    user = uni.getStorageSync('userInfo') || null
  } catch (e) {
    user = null
  }
  return {
    ...data,
    opUid: user && user.uid !== undefined ? user.uid : data.opUid,
    opRole: (user && user.role) || data.opRole || '',
  }
}

const _admin = (action, opts) => (data = {}) => _callFunction(action, _adminAuth(data), opts)

export const adminDashboard = _admin('admin.dashboard')

export const adminList = (data) => _callFunction('admin.list', _adminAuth(data))

export const adminProductCreate = _admin('admin.products.create')
export const adminProductUpdate = _admin('admin.products.update')
export const adminProductDelete = _admin('admin.products.delete')
export const adminCourseCreate = _admin('admin.courses.create')
export const adminCourseUpdate = _admin('admin.courses.update')
export const adminCourseEpisodeUpdate = _admin('admin.course.episode.update')
export const adminOrderShip = _admin('admin.orders.ship')

/* ============ 养生次卡 (2026-11-24) ============ */
/* 我的次卡: 支付成功的次卡商品由云函数自动发卡, 此处按 uid 拉取 */
export const myHealthCards = (params = {}) =>
  __USE_MOCK__ ? _fromMock(() => [])() : _callFunction('health.myCards', params)
/* 自助打卡核销一次 (服务端原子扣减 + 写流水) */
export const healthCheckin = (params) =>
  __USE_MOCK__ ? _fromMock(() => ({ remain: 0, message: 'ok' }))() : _callFunction('health.checkin', params)
/* 我的核销流水 */
export const myHealthCheckins = (params = {}) =>
  __USE_MOCK__ ? _fromMock(() => [])() : _callFunction('health.checkins', params)
/* 后台: 次卡列表 / 核销 / 核销流水 */
export const adminCardsList = _admin('admin.cards.list')
export const adminCardsCheckin = _admin('admin.cards.checkin')
export const adminCardsCheckins = _admin('admin.cards.checkins')
export const adminOrderRefund = _admin('admin.orders.refund')
export const adminOrderRefundCourse = _admin('admin.orders.refundCourse')
/* 虚拟订单强制退款 (超管): 可传 amount 自定义金额, 超过实付的部分由服务端补偿为元宝 */
export const adminOrderForceRefund = _admin('admin.orders.forceRefund')
export const adminOrderDelete = _admin('admin.orders.delete')
export const adminPandaoCreate = _admin('admin.pandao.create')
export const adminPandaoDelete = _admin('admin.pandao.delete')
export const adminUserCreate = _admin('admin.users.create')
export const adminUserUpdate = _admin('admin.users.update')
export const adminUserDelete = _admin('admin.users.delete')
export const adminUserSearch = _admin('admin.users.search')
export const adminLiveCreate = _admin('admin.lives.create')
export const adminLiveUpdate = _admin('admin.lives.update')
export const adminMomentAudit = _admin('admin.moments.audit')
export const momentLike = (data) => _callFunction('moments.like', data)
export const myLikes = (data) => _callFunction('moments.myLikes', data)
export const followUser = (data) => _callFunction('user.follow', data)
export const followList = (data) => _callFunction('user.followList', data)
export const userProfile = (data) => _callFunction('user.profile', data)
export const adminMomentDelete = _admin('admin.moments.delete')
export const adminAssignDaoCodes = _admin('admin.assignDaoCodes')
export const adminCouponCreate = _admin('admin.coupons.create')
export const adminCouponUpdate = _admin('admin.coupons.update')
export const adminCouponDelete = _admin('admin.coupons.delete')
export const adminRecentOrders = _admin('admin.recentOrders')
export const adminOrderAnalysis = _admin('admin.orderAnalysis')
export const adminPointsLedger = _admin('admin.pointsLedger')
export const adminOrderReconcile = _admin('admin.orders.reconcile')
export const adminSettingsGet = _admin('admin.settings.get')
export const adminSettingsSave = _admin('admin.settings.save')
export const adminVideosList = _admin('admin.oss.videos.list')
export const adminVideoMigrate = _admin('admin.oss.videos.migrate', { timeout: 60000 })
export const adminVideoMigrateProgress = _admin('admin.oss.videos.migrate.progress', { timeout: 15000 })
export const adminVideoDelete = _admin('admin.oss.videos.delete')
export const adminOssConfigTest = _admin('admin.oss.config.test')
export const adminSmsTest = _admin('admin.sms.test')
/* 物流: 公司列表 + 重新订阅轨迹 (快递鸟) */
export const adminLogisticsList = _admin('admin.logistics.list')
export const adminLogisticsSubscribe = _admin('admin.logistics.subscribe')
/* 在线下单(预约取件): 快递公司分配运单号并上门取件 */
export const adminLogisticsCreateOrder = _admin('admin.logistics.createOrder')
/* 取电子面单模板 (重复打印) */
export const adminLogisticsPrintTemplate = _admin('admin.logistics.printTemplate')
/* 查某快递公司可用的月结账号 (发货页自动匹配/切换) */
export const adminLogisticsAccounts = _admin('admin.logistics.accounts')
/* 微信物流助手下单 (现付 SF_CASH/DB_CASH, 免月结账号) */
export const adminLogisticsWxCreateOrder = _admin('admin.logistics.wxCreateOrder')
export const adminCateList = _admin('admin.categories.list')
export const adminCateCreate = _admin('admin.categories.create')
export const adminCateUpdate = _admin('admin.categories.update')
export const adminCateDelete = _admin('admin.categories.delete')
export const updateProfile = (data) => _callFunction('user.updateProfile', data)
export const userAssets = (data) => _callFunction('user.assets', data)
export const wechatLogin = (data) => _callFunction('user.wechatLogin', data)
export const wechatCheck = () => _callFunction('user.wechatCheck', {})
export const phoneLogin = (data) => _callFunction('user.phoneLogin', data)
/* 抖音小程序手机号一键登录: 与微信 phoneLogin 同链路(按手机号查账号/自动注册/发令牌),
   区别仅在"授权码 → 手机号"的换取方式(抖音用 client_token 消费动态 code) */
export const douyinPhoneLogin = (data) => _callFunction('user.douyinPhoneLogin', data)
/* 抖音担保支付: 预下单拿 orderInfo(order_id+order_token) 供前端 tt.pay 拉起收银台 */
export const douyinPrepay = (data) => _callFunction('douyin.prepay', data)
/* 抖音支付状态查询: 前端轮询兜底, 防平台回调丢失 */
export const douyinPayQuery = (data) => _callFunction('douyin.payQuery', data)
export const getPayConfig = () => _callFunction('app.payConfig', {})
export const fileUrl = (data) => _callFunction('app.fileUrl', data)
export const getPandaoList = () => _callFunction('pandao.list', {})
export const getRecommendedMoments = () => _callFunction('moments.recommended', {})
export const pandaoBook = (data) => _callFunction('pandao.book', { ...data, platform: platformTag() })
export const pandaoCancel = (data) => _callFunction('pandao.cancel', data)
export const getPandaoMine = (data) => _callFunction('pandao.mine', data)
export const getPandaoDetail = (data) => _callFunction('pandao.detail', data)
/* 盘道场次: 已预约用户列表 (不论是否支付成功) */
export const getPandaoBookers = (data) => _callFunction('pandao.bookers', data)
export const orderPayBalance = (data) => _callFunction('order.payBalance', data)
export const orderFreeConfirm = (data) => _callFunction('order.freeConfirm', data)
export const alipayPrepay = (data) => _callFunction('order.alipayPrepay', data)
export const rechargeCreate = (data) => _callFunction('recharge.create', { ...data, platform: platformTag() })
export const bindWechatPhone = (data) => _callFunction('user.bindWechatPhone', data)
export const adminPandaoUpdate = _admin('admin.pandao.update')
export const getMyCoupons = (data) => _callFunction('user.coupons', data)
export const getMyFavorites = (data) => _callFunction('user.favorites', data)
export const toggleFavoriteProduct = (data) => _callFunction('user.favorite.toggle', data)
export const getMyFootprints = (data) => _callFunction('user.footprints', data)
export const addFootprint = (data) => _callFunction('user.footprint.add', data)
export const submitFeedback = (data) => _callFunction('user.feedback', data)
export const getMyMessages = (data) => _callFunction('user.messages', data)
export const getUnreadCount = (data) => _callFunction('user.unread', data)
export const markMessagesRead = (data) => _callFunction('user.messages.read', data)
export const getMyVip = (data) => _callFunction('user.vip', data)
export const aiJiepan = (data) => _callFunction('ai.jiepan', data)
export const aiAsk = (data) => _callFunction('ai.ask', data)
export const adminFeedbacksList = _admin('admin.feedbacks.list')
export const adminFeedbackReply = _admin('admin.feedbacks.reply')
export const adminFeedbackDelete = _admin('admin.feedbacks.delete')
export const submitAftersale = (data) => _callFunction('aftersale.submit', data)
export const getMyAftersales = (data) => _callFunction('aftersale.my', data)
export const adminAftersalesList = _admin('admin.aftersales.list')
export const adminAftersaleReply = _admin('admin.aftersales.reply')
export const adminAftersaleDelete = _admin('admin.aftersales.delete')
