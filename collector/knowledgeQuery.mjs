/** 浏览器计算向量和采集器检索必须使用同一句问题。 */
export function knowledgeQuery(question, previousQuestion = "") {
  const current = typeof question === "string" ? question.trim().slice(0, 1000) : "";
  const previous = typeof previousQuestion === "string" ? previousQuestion.trim().slice(0, 1000) : "";
  const followUp = /^(?:那么|那[他她它这]|[他她它](?:们)?|这(?:个|些|项|种|笔|家)|该(?:公司|产品|工具|视频|投资)|还有呢|然后呢|后来呢|结果呢|为什么呢|how about|what about|what happened next)\s*/iu;
  const context = previous.slice(0, Math.max(0, 999 - current.length));
  return context && followUp.test(current) ? `${context}\n${current}` : current;
}
