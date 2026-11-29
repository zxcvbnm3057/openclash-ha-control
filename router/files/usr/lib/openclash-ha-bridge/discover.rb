require 'yaml'
# OpenClash already ships Ruby/Psych; do not require the optional ruby-json package.
def json(value)
  case value
  when String
    '"' + value.each_codepoint.map { |c|
      c == 34 ? '\\"' : c == 92 ? '\\\\' : c < 32 ? format('\\u%04x', c) : c.chr(Encoding::UTF_8)
    }.join + '"'
  when Array then '[' + value.map { |v| json(v) }.join(',') + ']'
  when Hash then '{' + value.map { |k,v| json(k.to_s) + ':' + json(v) }.join(',') + '}'
  else raise 'unsupported value'
  end
end
begin
  document = YAML.safe_load(File.read(ARGV.fetch(0)), permitted_classes: [], permitted_symbols: [], aliases: true)
  if ARGV[1] == '--nodes'
    nodes = document.is_a?(Hash) ? document.fetch('proxies', []) : []
    raise 'invalid proxies' unless nodes.is_a?(Array)
    puts json(nodes.map { |node| node['name'] if node.is_a?(Hash) && node['name'].is_a?(String) }.compact)
    exit
  end
  providers = document.is_a?(Hash) ? document.fetch('proxy-providers', {}) : {}
  raise 'invalid providers' unless providers.is_a?(Hash)
  result = providers.sort_by { |name,_| name.to_s }.map do |name, p|
    next unless p.is_a?(Hash) && p['type'] == 'http' && p['url'].is_a?(String)
    headers = {}
    (p['header'] || {}).each { |k,v| headers[k.to_s] = v.is_a?(Array) ? v.join(', ') : v.to_s }
    {'key' => name.to_s, 'name' => name.to_s, 'url' => p['url'], 'headers' => headers}
  end.compact
  puts json(result)
rescue StandardError
  warn 'provider_discovery_failed'
  exit 1
end
