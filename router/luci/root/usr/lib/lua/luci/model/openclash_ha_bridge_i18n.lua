local M = {}
local zh = {
 ['When disabled, queries and control require no authentication. Disabling JWT retains the saved public key; enable it again to resume verification.']='取消勾选后，查询与控制均无需认证，但保留已保存的公钥；重新勾选后恢复 JWT 验签。',
 ['Authentication']='认证模式', ['No authentication']='无认证', ['Public key']='公钥', ['Loaded']='已加载', ['Missing or invalid']='缺失或无效',
 ['Only the Bridge is controlled here. Save settings, then stop and start the Bridge to apply them.']='此页面仅控制 Bridge。保存配置后，停止并启动 Bridge 以应用配置，不会启停 OpenClash。',
 ['Status']='状态',
 ['LAN listen IPv4 address']='局域网监听 IPv4 地址',
 ['Listen port (1024–65535)']='监听端口（1024–65535）',
 ['Enable JWT-only authentication']='启用仅 JWT 认证',
 ['When disabled, queries and control require no authentication. Enable after pasting the HA RSA public key. JWT has no fallback. This page cannot disable existing JWT authentication.']='未启用时，查询与控制均无需认证。粘贴 HA 的 RSA 公钥后再勾选 JWT；JWT 不会回退，此页面不能关闭已启用的 JWT 认证。',
 ['HA RSA public PEM (at least 2048 bits)']='HA RSA 公钥 PEM（至少 2048 位，可暂留空）',
 ['Maximum 16 KiB. Public key only; never paste a private key. Leave blank to retain the installed key. No key is required for no authentication.']='最多 16 KiB，只能粘贴公钥，不能粘贴私钥。留空会保留已安装公钥；无认证模式不需要公钥。',
 ['Bridge service']='Bridge 服务', ['Start Bridge']='启动 Bridge', ['Stop Bridge']='停止 Bridge', ['Refresh status']='刷新状态',
 ['Waiting for Bridge command…']='正在执行 Bridge 命令…',
 ['Request failed. Check LuCI session and router logs.']='请求失败，请检查 LuCI 登录状态和路由器日志。',
 ['Request failed or timed out. Refresh status before retrying.']='请求失败或超时，请先刷新状态再重试。'
}
function M.translate(text)
  local i18n = require('luci.i18n')
  local lang = i18n.context and i18n.context.lang or ''
  if tostring(lang):lower():match('^zh') then return zh[text] or text end
  return i18n.translate(text)
end
return M
