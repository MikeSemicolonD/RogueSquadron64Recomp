// The Explorer's library: Rogue Squadron 64 file formats and the edits made to them, with no page or renderer in it. Its code is the parts
// in lib/, which this file loads and runs in order to build the RS64 object. Plain scripts, so index.html works from file://; Node tests
// require this file. Formats: rogue_squadron64/docs/{data_blob,hob_files,hmt_files,hmp_files,dat_files}.
const RS64_LIB_PARTS = ['base', 'models', 'audio', 'terrain', 'dat', 'rules', 'stock_rules', 'mods', 'cutscene'];

// Each part takes what it needs from RS64 and adds its own, so a part only uses the parts before it.
function rs64LibBuild()
{
  globalThis.RS64 = {};

  for (const p of RS64_LIB_PARTS)
    RS64_PARTS[p](RS64);
}

// The library as source text, for a Web Worker started from a blob (no server needed).
const rs64LibSource = () => `globalThis.RS64 = {};\n${RS64_LIB_PARTS.map((p) => `(${RS64_PARTS[p]})(RS64);`).join('\n')}`;

if (typeof document === 'undefined')
{
  for (const p of RS64_LIB_PARTS)
    require(`./lib/${p}.js`);

  rs64LibBuild();
}
else
{
  // Cache-busted: browsers otherwise keep an old parser after a part changes, even on a normal reload.
  const v = Date.now();

  document.write(RS64_LIB_PARTS.map((p) => `<script src="lib/${p}.js?v=${v}"><\/script>`).join('') + '<script>rs64LibBuild();<\/script>');
}
