local p=require('platform')
local M={}
local function list(value)
  if type(value)=='table' then return value end
  local out={}; for s in tostring(value or ''):gmatch('[^\r\n]+') do out[#out+1]=s end
  return out
end
function M.sources(c)
  local out={}
  local u=p.uci()
  local path=u:get('openclash','config','config_path')
  if not path or path=='' then u:unload('openclash'); return out,'discovery_config_missing' end
  if not path:match('^/etc/openclash/config/[^/]+%.ya?ml$') then u:unload('openclash'); return out,'discovery_config_path' end
  local filename=path:match('([^/]+)%.ya?ml$')
  local found={}; local warning
  local defaults={['User-Agent']='Clash'}
  u:foreach('openclash','config_subscribe',function(s)
    if s.name==filename then
      defaults['User-Agent']=s.sub_ua or 'Clash'
      for _,line in ipairs(list(s.sub_headers)) do
        local k,v=line:match('^([^:%s]+):%s*(.-)%s*$')
        if k then defaults[k]=v else warning='discovery_invalid_headers' end
      end
    end
  end)
  local function from_section(s,field)
    if s.name~=filename then return end
    local headers={}; for k,v in pairs(defaults) do headers[k]=v end
    headers['User-Agent']=s.sub_ua or headers['User-Agent']
    for _,line in ipairs(list(s.sub_headers)) do
      local k,v=line:match('^([^:%s]+):%s*(.-)%s*$'); if k then headers[k]=v end
    end
    local entries=list(s[field])
    for _,raw in ipairs(entries) do
      local url,name=raw:match('^(.-)#name=(.+)$'); url=url or raw
      -- Several unnamed URLs have no durable identity; require explicit IDs.
      if #entries==1 or name then
        found[#found+1]={key=s['.type']..':'..filename..':'..(name or 'single'),name=name or filename,url=url,headers=headers,config_file=path:match('([^/]+)$')}
      else warning='discovery_requires_explicit_ids' end
    end
  end
  u:foreach('openclash','subscribe_info',function(s) from_section(s,'url') end)
  if #found==0 and p.fs.access(path) then
    if p.fs.access('/usr/bin/ruby') then
      local raw=p.capture({'/usr/bin/ruby','/usr/lib/openclash-ha-bridge/discover.rb',path},5)
      local providers=raw and p.decode(raw)
      if type(providers)=='table' then
        for _,s in ipairs(providers) do
          local headers={}; for k,v in pairs(defaults) do headers[k]=v end
          for k,v in pairs(s.headers or {}) do headers[k]=v end
          s.headers=headers; s.key='provider:'..path..':'..s.key; found[#found+1]=s
        end
      else warning='yaml_discovery_failed' end
    else warning='yaml_parser_unavailable' end
  end
  if #found==0 then u:foreach('openclash','config_subscribe',function(s) from_section(s,'address') end) end
  u:unload('openclash')
  -- Persist source identities on flash only when new source slots appear. URLs and
  -- display names are deliberately absent from this registry and public IDs.
  local registry_path='/etc/openclash-ha-bridge/source-ids.json'
  local registry=p.readjson(registry_path)
  if p.fs.access(registry_path) and type(registry)~='table' then error('source_registry_invalid') end
  registry=registry or {}; local changed=false; local ids={}
  for _,s in ipairs(out) do ids[s.id]=true end
  for _,s in ipairs(found) do
    if #out>=64 then warning='discovery_source_limit'; break
    elseif not p.core.url(s.url) then warning='discovery_invalid_url'
    else
      local id=registry[s.key]
      if not id then id='auto_'..p.id(); registry[s.key]=id; changed=true end
      if not ids[id] then
        ids[id]=true; s.id=id; s.key=nil
        local valid=p.core.sources({s})
        if valid then out[#out+1]=s else warning='discovery_invalid_headers' end
      else warning='discovery_duplicate_identity' end
    end
  end
  if changed then p.atomic(registry_path,registry) end
  if #out==0 and not warning then warning='no_subscription_sources' end
  return out,warning
end
function M.all(c)
  local cache=p.readjson(p.root..'/quota.json') or {}
  local subscriptions={}; local any=false; local migrated=false
  for _,record in ipairs(cache.subscriptions or {}) do
    if record.used~=nil or record.remaining~=nil or record.remaining_percent~=nil or record.quota_type~=nil then migrated=true end
    record.used,record.remaining,record.remaining_percent,record.quota_type=nil,nil,nil,nil
    for _,field in ipairs({'upload','download','total','expire','updated_at','last_error'}) do
      if record[field]==nil then record[field]=p.null end
    end
    if record.available and type(record.updated_at)=='number' and os.time()-record.updated_at>=43200 then record.stale=true end
    subscriptions[#subscriptions+1]=record; any=any or record.available
  end
  if migrated then p.atomic(p.root..'/quota.json',cache) end
  local config_sources={}; local config_nodes={}; local config_error
  local u=p.uci(); local path=u:get('openclash','config','config_path'); u:unload('openclash')
  if type(path)=='string' and path:match('^/etc/openclash/config/[^/]+%.ya?ml$') then
    local filename=path:match('([^/]+)$')
    for _,record in ipairs(subscriptions) do
      if record.config_file==filename then config_sources[#config_sources+1]=record.id end
    end
    if #config_sources==1 and p.fs and p.fs.access('/usr/bin/ruby') and p.fs.access(path) then
      local raw=p.capture({'/usr/bin/ruby','/usr/lib/openclash-ha-bridge/discover.rb',path,'--nodes'},5)
      local nodes=raw and p.decode(raw)
      if type(nodes)=='table' then config_nodes=nodes else config_error='config_nodes_parse_failed' end
    elseif #config_sources==1 then
      config_error='config_nodes_parser_unavailable'
    end
  end
  return {available=any,subscriptions=subscriptions,discovery_error=cache.discovery_error or p.null,
    config_sources=config_sources,config_nodes=config_nodes,config_error=config_error or p.null}
end
function M.refresh(c,deadline)
  local sources,warning=M.sources(c); local old=M.all(c); local byid={}
  for _,s in ipairs(old.subscriptions) do byid[s.id]=s end
  local result={subscriptions={},discovery_error=warning and p.core.error(warning) or p.null}
  local failed=warning~=nil
  for _,s in ipairs(sources) do
    result.subscriptions[#result.subscriptions+1]=p.core.cached(s,byid[s.id],os.time(),nil,'refresh_in_progress',p.null)
  end
  p.atomic(p.root..'/quota.json',result)
  for index,s in ipairs(sources) do
    local now=os.time(); local values,err
    if now>=deadline-2 then err='refresh_timeout'
    else
      local h; h,err=p.fetch(s.url,s.headers,math.min(25,deadline-now-2),true)
      if h then values,err=p.core.quota(h['subscription-userinfo']) end
    end
    result.subscriptions[index]=p.core.cached(s,byid[s.id],now,values,err,p.null)
    failed=failed or err~=nil
    p.atomic(p.root..'/quota.json',result)
  end
  -- Discovery failure must retain the last known values, explicitly stale.
  if warning then
    local seen={}; for _,s in ipairs(result.subscriptions) do seen[s.id]=true end
    for _,s in ipairs(old.subscriptions) do
      if not seen[s.id] then result.subscriptions[#result.subscriptions+1]=p.core.cached(s,s,os.time(),nil,warning,p.null) end
    end
  end
  p.atomic(p.root..'/quota.json',result)
  return not failed,failed and 'refresh_failed' or nil
end
return M
