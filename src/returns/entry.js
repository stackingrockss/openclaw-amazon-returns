import { defineToolPlugin } from 'openclaw/plugin-sdk/tool-plugin';
import { readFileSync } from 'node:fs';
import { specs, setup } from './index.mjs';

const manifest=JSON.parse(readFileSync(new URL('./openclaw.plugin.json',import.meta.url),'utf8'));
const instances=new WeakMap();
const entry=defineToolPlugin({
  id:manifest.id,name:manifest.name,description:manifest.description,
  activation:manifest.activation,configSchema:manifest.configSchema,
  tools:tool=>specs.map(spec=>tool({...spec,
    factory:({api,toolContext})=>instances.get(api)?.(spec.name,toolContext)??null,
  })),
});
const registerTools=entry.register;
entry.register=api=>{
  instances.set(api,setup(api));
  registerTools(api);
};
export default entry;
