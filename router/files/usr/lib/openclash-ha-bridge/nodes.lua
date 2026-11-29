local p=require('platform')
local M={}
local function name(v) return type(v)=='string' and #v>0 and #v<=512 and not v:find('[%c]') end
function M.escape(v) return (v:gsub('([^%w%-_%.~])',function(c) return string.format('%%%02X',c:byte()) end)) end
local function request(path,method,data,budget)
  local controller,err=p.controller()
  if not controller then return nil,err end
  local headers,e,body=p.fetch(controller.url..path,controller.headers,budget or 3,false,method or 'GET',data and p.encode(data))
  if not headers then return nil,e end
  if method then return true end
  local value=body and p.decode(body)
  if type(value)~='table' then return nil,'mihomo_invalid_response' end
  return value
end
local function failure(code) return 503,{error=p.core.error(code or 'mihomo_unavailable')} end
function M.handle(path,body)
  if path=='/api/providers/proxies' then
    local value,err=request('/providers/proxies')
    if not value or type(value.providers)~='table' then return failure(err or 'mihomo_invalid_response') end
    local providers={}
    for key,provider in pairs(value.providers) do
      if name(key) and type(provider)=='table' then
        local nodes={}
        for _,node in ipairs(type(provider.proxies)=='table' and provider.proxies or {}) do
          if type(node)=='table' and name(node.name) then nodes[#nodes+1]={name=node.name,type=type(node.type)=='string' and node.type or nil} end
        end
        providers[key]={proxies=nodes}
      end
    end
    return 200,{providers=providers}
  end
  if path=='/api/proxies' or path=='/api/configs' then
    local value,err=request(path:sub(5))
    if not value then return failure(err) end
    if path=='/api/configs' then
      if value.mode~='rule' and value.mode~='global' and value.mode~='direct' then return failure('mihomo_invalid_response') end
      return 200,{mode=value.mode}
    end
    if type(value.proxies)~='table' then return failure('mihomo_invalid_response') end
    local safe={}
    for key,node in pairs(value.proxies) do
      if name(key) and type(node)=='table' and type(node.type)=='string' then
        local members,history={},{}
        for _,member in ipairs(type(node.all)=='table' and node.all or {}) do
          if name(member) then members[#members+1]=member end
        end
        for _,item in ipairs(type(node.history)=='table' and node.history or {}) do
          if type(item)=='table' and type(item.delay)=='number' then history[#history+1]={delay=item.delay,time=type(item.time)=='string' and item.time or nil} end
        end
        safe[key]={type=node.type,now=name(node.now) and node.now or nil,all=node.all and members or nil,history=history}
      end
    end
    return 200,{proxies=safe}
  end
  local fields=path=='/api/select' and {group=true,name=true} or path=='/api/mode' and {mode=true} or {node=true,url=true,timeout=true}
  if type(body)~='table' then return 400,{error=p.core.error('invalid_body')} end
  for k in pairs(body) do if not fields[k] then return 400,{error=p.core.error('invalid_body')} end end
  if path=='/api/mode' then
    if body.mode~='rule' and body.mode~='global' and body.mode~='direct' then return 400,{error=p.core.error('invalid_mode')} end
    local ok,err=request('/configs','PATCH',{mode=body.mode})
    if not ok then return failure(err) end
    local value,e=request('/configs')
    if not value or value.mode~=body.mode then return failure(e or 'readback_failed') end
    return 200,{mode=value.mode}
  end
  if path=='/api/select' then
    if not name(body.group) or not name(body.name) then return 400,{error=p.core.error('invalid_selection')} end
    local target='/proxies/'..M.escape(body.group)
    local group,err=request(target)
    if not group then return failure(err) end
    if group.type~='Selector' then return 400,{error=p.core.error('group_read_only')} end
    local member=false
    for _,v in ipairs(type(group.all)=='table' and group.all or {}) do if v==body.name then member=true end end
    if not member then return 400,{error=p.core.error('invalid_selection')} end
    local ok,e=request(target,'PUT',{name=body.name})
    if not ok then return failure(e) end
    local result,re=request(target)
    if not result or result.now~=body.name then return failure(re or 'readback_failed') end
    return 200,{type=result.type,all=result.all,now=result.now}
  end
  if not name(body.node) or type(body.url)~='string' or #body.url>2048 or not p.core.url(body.url)
    or type(body.timeout)~='number' or body.timeout%1~=0 or body.timeout<1 or body.timeout>5000 then
    return 400,{error=p.core.error('invalid_delay')}
  end
  local value,err=request('/proxies/'..M.escape(body.node)..'/delay?url='..M.escape(body.url)..'&timeout='..body.timeout,nil,nil,7)
  if not value or type(value.delay)~='number' or value.delay<=0 or value.delay~=value.delay or value.delay==math.huge then return failure(err or 'delay_unavailable') end
  return 200,{latency={[body.node]=value.delay}}
end
return M
