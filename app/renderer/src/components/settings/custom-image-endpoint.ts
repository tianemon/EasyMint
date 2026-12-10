/**
 * 端点增删改之后 `imageModel` 该是什么。
 *
 * 只在「当前选中的就是被改动的那个端点」时才跟着变。**不能用端点列表判断选中项是否仍有效**：
 * 内置生图模型（openrouter / radius 的那批）永远不在端点列表里，拿列表比对会在用户新增或删除
 * 任意端点时把它们的选中项静默换掉。
 */
import type { CustomImageEndpoint, ModelReference } from "@shared/native-ai";

const encode = (value: ModelReference) => JSON.stringify(value);
const referenceOf = (endpoint: CustomImageEndpoint) => encode({ provider: endpoint.id, model: endpoint.model });

/**
 * @param image 当前选中项（编码后的引用，空串表示未选）
 * @param endpoints **改动前**的端点列表
 * @param endpoint 被增删改的端点（编辑时是改动后的形状）
 * @param removed 这次操作是否删除
 */
export function imageAfterEndpointChange(
  image: string,
  endpoints: readonly CustomImageEndpoint[],
  endpoint: CustomImageEndpoint,
  removed = false,
): string {
  // 未选时：新增/编辑顺手选上它，删除则保持未选
  if (!image) return removed ? "" : referenceOf(endpoint);
  const previous = endpoints.find(item => item.id === endpoint.id);
  // 选中的不是这个端点（内置模型或其他端点）→ 原样保留
  if (!previous || encode({ provider: previous.id, model: previous.model }) !== image) return image;
  // 选中的就是它：编辑后跟随新模型名，删除后清空（留着会让后端判「不可用」并卡住保存）
  return removed ? "" : referenceOf(endpoint);
}
