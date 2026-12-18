import React, { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { ExploreConnection } from "../../services/explorer";
import { downloadAnalysisFile, exportVideoAnalysisBatch, getCollectionSummary, type FavoriteSummaryResult } from "../../services/videoAnalysis";
import { ErrorLine, kit, Loading, SmallButton } from "./CreatorKit";
import { Markdown } from "./markdownView";
import { workspaceColors as color, workspaceFonts as font, workspaceRadii as radius } from "./workspaceTheme";

export type CollectionSummarySource = NonNullable<FavoriteSummaryResult["sources"]>[number];

export function CollectionSummaryReader({ connection, accountId, batchId, onOpenSource, inset = false }: {
  connection: ExploreConnection; accountId?: string | null; batchId: string;
  onOpenSource: (source: CollectionSummarySource) => void; inset?: boolean;
}) {
  const [summary, setSummary] = useState<FavoriteSummaryResult | null>(null);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [exporting, setExporting] = useState(false);
  const [revision, refresh] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const { baseUrl, token } = connection;

  useEffect(() => {
    const controller = new AbortController();
    setSummary(null); setError(""); setFeedback("");
    getCollectionSummary({ baseUrl, token }, batchId, controller.signal, accountId).then(value => {
      if (!controller.signal.aborted) setSummary(value);
    }, cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "读取收藏夹主题综述失败。");
    });
    return () => controller.abort();
  }, [baseUrl, token, batchId, accountId, revision]);
  useEffect(() => { if (!inset) heading.current?.scrollIntoView({ block: "start" }); }, [summary, inset]);

  if (error) return <ErrorLine text={error} onRetry={() => refresh(value => value + 1)} />;
  if (!summary) return <Loading label="正在读取收藏夹主题综述" />;

  async function copy(markdown: string) {
    try { await navigator.clipboard.writeText(markdown); setFeedback("已复制综述 Markdown。"); }
    catch { setFeedback("复制失败，请手动选择文本。"); }
  }

  async function exportZip() {
    setExporting(true); setFeedback("");
    try { downloadAnalysisFile(await exportVideoAnalysisBatch(connection, undefined, accountId, batchId), "收藏夹解析结果.zip"); }
    catch (cause) { setFeedback(cause instanceof Error ? cause.message : "无法导出收藏夹解析结果。"); }
    finally { setExporting(false); }
  }

  return <View style={[styles.summary, !inset && styles.card]}>
    <h2 className="rv-collection-title" ref={heading}>{summary.article.title}</h2>
    <View style={kit.row}>
      <SmallButton label="复制综述" onPress={() => void copy(summary.markdown)} />
      <SmallButton label={exporting ? "正在导出…" : "导出整夹 Markdown ZIP"} disabled={exporting} onPress={() => void exportZip()} />
    </View>
    {feedback && <Text accessibilityLiveRegion="polite" style={kit.muted}>{feedback}</Text>}
    <View style={styles.section}><Text style={styles.heading}>核心观点</Text><Markdown compact text={summary.article.overview} /></View>
    {summary.entries.map((entry, index) => {
      const source = summary.sources?.find(item => item.number === entry.source + 1);
      return <View key={index} style={styles.section}>
        <View style={kit.row}><Text style={styles.heading}>{entry.title}</Text>
          {source && <SmallButton label={`[${source.number}] ${source.title}`} onPress={() => onOpenSource(source)} />}
        </View><Markdown compact text={entry.text} />
      </View>;
    })}
    <View style={styles.section}><Text style={styles.heading}>总结</Text><Markdown compact text={summary.article.summary} /></View>
  </View>;
}

const styles = StyleSheet.create({
  summary: { gap: 16 },
  card: { padding: 20, borderWidth: 1, borderColor: color.borderSoft, borderRadius: radius.medium, backgroundColor: color.surface },
  section: { gap: 8 },
  heading: { color: color.textSecondary, fontFamily: font.body, fontSize: 15, fontWeight: "500" },
});
