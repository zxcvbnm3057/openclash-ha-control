local M={}
local alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
local values={}
for i=1,#alphabet do values[alphabet:sub(i,i)]=i-1 end
function M.base64url(s)
  if type(s)~='string' or s=='' or s:find('[^%w_%-]') or #s%4==1 then return nil end
  local out,buffer,bits={},0,0
  for i=1,#s do
    local v=values[s:sub(i,i)]; if not v then return nil end
    buffer=buffer*64+v; bits=bits+6
    if bits>=8 then
      bits=bits-8; local divisor=2^bits
      out[#out+1]=string.char(math.floor(buffer/divisor)); buffer=buffer%divisor
    end
  end
  if buffer~=0 then return nil end
  return table.concat(out)
end
-- JWT objects are flat. Parse their members separately to reject duplicate names
-- and numeric strings/rounding before the JSON library loses that information.
local function object(raw,p,numeric)
  if not raw then return nil end
  local pos,out=1,{}
  local function ws() local _,e=raw:find('^[ \t\r\n]*',pos); pos=(e or pos-1)+1 end
  local function str()
    if raw:sub(pos,pos)~='"' then return nil end
    local start=pos; pos=pos+1
    while pos<=#raw do
      local c=raw:sub(pos,pos)
      if c=='"' then pos=pos+1; return p.decode(raw:sub(start,pos-1)) end
      if c=='\\' then pos=pos+1 end
      pos=pos+1
    end
  end
  ws(); if raw:sub(pos,pos)~='{' then return nil end; pos=pos+1; ws()
  if raw:sub(pos,pos)=='}' then return nil end
  while true do
    local key=str(); if type(key)~='string' or out[key]~=nil then return nil end
    ws(); if raw:sub(pos,pos)~=':' then return nil end; pos=pos+1; ws()
    local value
    if numeric[key] then
      local text=raw:match('^(%d+)',pos)
      if not text or (#text>1 and text:sub(1,1)=='0') then return nil end
      value=p.core.integer(text); if not value then return nil end; pos=pos+#text
    else value=str(); if type(value)~='string' then return nil end end
    out[key]=value; ws()
    local c=raw:sub(pos,pos); pos=pos+1
    if c=='}' then ws(); if pos<=#raw then return nil end; return out end
    if c~=',' then return nil end; ws()
  end
end
function M.authorize(auth,method,token,p)
  local ok,allowed,status,reason=pcall(function()
    if type(token)~='string' or #token>8192 then return false,401 end
    local h,c,s=token:match('^([%w_%-]+)%.([%w_%-]+)%.([%w_%-]+)$')
    if not h then return false,401 end
    local header=object(M.base64url(h),p,{})
    if not header or header.alg~='RS256' or header.typ~='JWT' then return false,401 end
    for k in pairs(header) do if k~='alg' and k~='typ' then return false,401 end end
    local signature=M.base64url(s)
    if not signature or #signature<256 then return false,401,'jwt_signature_encoding' end
    local verified,reason=p.verify_jwt(auth.public_key_file,h..'.'..c,signature)
    if not verified then return false,401,reason or 'jwt_signature_rejected' end
    local claims=object(M.base64url(c),p,{iat=true,nbf=true,exp=true})
    if not claims or claims.iss~=auth.issuer or claims.aud~=auth.audience then return false,401,'jwt_claims_rejected' end
    local iat,nbf,exp=claims.iat,claims.nbf,claims.exp
    local now=os.time()
    if not iat or not nbf or not exp or exp<=iat or exp-iat>60 or nbf<iat or nbf>=exp or iat>now+5 or nbf>now+5 or exp<=now-5 then return false,401,'jwt_time_rejected' end
    if claims.scope~='read' and claims.scope~='control' then return false,401 end
    if claims.scope=='read' and method~='GET' then return false,403 end
    return true
  end)
  if not ok then return false,401 end
  return allowed,status,reason
end
return M
