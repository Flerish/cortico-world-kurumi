/** 包入口:默认导出 `WorldDefinition`,加载器按 `cortico.kind === 'world'` 认它。 */
import { KURUMI } from './definition.ts';

export default KURUMI;
export { KURUMI };
export type { KurumiConfigSection } from './config.ts';
