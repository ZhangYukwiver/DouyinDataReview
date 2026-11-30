import React, { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { RefreshCw, Settings } from "lucide-react-native";
import type { ExploreConnection } from "../../services/explorer";
import { formatKuaishouCount, readKuaishouCreator, type KuaishouCreatorResult } from "../../services/kuaishou";
import { Empty, ErrorLine, ExportButton, kit, Loading, MetricTile, Panel, RankTable, Segmented, SmallButton } from "./CreatorKit";
import { contentStyles as style } from "./ContentWorkspaceControls";
import { workspaceColors as color } from "./workspaceTheme";

type Props = {
  connection: ExploreConnection;
  accountId: string;
  onOpenSettings: () => void;
  onManageAccount: () => void;
  onOpenKuaishou?: () => void;
};

type DayRange = 7 | 14 | 30;
type RawRecord = Record<string, unknown>;

const asRecord = (value: unknown): RawRecord =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as RawRecord) : {};
const asList = (value: unknown): RawRecord[] =>
  Array.isArray(value) ? value.map(asRecord) : [];
const numOf = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.replace(/,/gu, ""));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};
const strOf = (value: unknown, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : value != null ? String(value) : fallback;

function extractMetrics(raw: RawRecord): Array<{ label: string; value: string; note?: string }> {
  const data = asRecord(raw.data ?? raw.overview ?? raw);
  const candidates: Array<[string, unknown]> = [
    ["总播放", data.playCount ?? data.viewCount ?? data.totalPlayCount ?? data.vv],
    ["新增粉丝", data.fansInc ?? data.newFans ?? data.netFans ?? data.fansCount],
    ["获赞", data.likeCount ?? data.totalLikeCount ?? data.likes],
    ["评论", data.commentCount ?? data.totalCommentCount ?? data.comments],
    ["分享", data.shareCount ?? data.totalShareCount ?? data.shares],
    ["主页访问", data.profileViewCount ?? data.homeVisitCount],
  ];
  const tiles = candidates
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([label, value]) => ({ label, value: formatKuaishouCount(numOf(value), strOf(value)) }));
  if (tiles.length) return tiles;
  return Object.entries(data)
    .filter(([, value]) => typeof value === "number" || (typeof value === "string" && /^[\d,.]+$/u.test(value)))
    .slice(0, 6)
    .map(([key, value]) => ({ label: key, value: formatKuaishouCount(numOf(value), strOf(value)) }));
}

function extractWorks(raw: RawRecord): Array<{ id: string; title: string; plays: number | null; likes: number | null; comments: number | null }> {
  const data = asRecord(raw.data ?? raw);
  const items = asList(data.list ?? data.photos ?? data.works ?? data.feeds);
  return items.map((item, index) => ({
    id: strOf(item.photoId ?? item.id ?? index),
    title: strOf(item.caption ?? item.title ?? item.workTitle, "未命名作品"),
    plays: numOf(item.viewCount ?? item.playCount ?? item.vv),
    likes: numOf(item.likeCount ?? item.realLikeCount),
    comments: numOf(item.commentCount),
  }));
}

function extractPortraitRows(raw: RawRecord): Array<[string, string]> {
  const data = asRecord(raw.data ?? raw);
  const list = asList(data.list ?? data.ageDistribution ?? data.provinceDistribution ?? data.genderDistribution);
  if (list.length) {
    return list.slice(0, 12).map((row) => [
      strOf(row.name ?? row.label ?? row.key, "未知"),
      strOf(row.percent ?? row.ratio ?? row.value ?? row.count, "—"),
    ]);
  }
  return Object.entries(data)
    .filter(([, value]) => typeof value === "number" || typeof value === "string")
    .slice(0, 12)
    .map(([key, value]) => [key, strOf(value)]);
}

export function KuaishouCreatorWorkspace({
  connection,
  accountId,
  onOpenSettings,
  onManageAccount,
  onOpenKuaishou,
}: Props) {
  const [dayType, setDayType] = useState<DayRange>(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [results, setResults] = useState<KuaishouCreatorResult[] | null>(null);

  const load = useCallback((range: DayRange) => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void readKuaishouCreator(connection, accountId, [
      { key: "user_info" },
      { key: "overview", params: { dayType: range } },
      { key: "work_list", params: { page: 1, limit: 20, status: 1 } },
      { key: "fans_overview", params: { dayType: range } },
      { key: "fans_portrait", params: { dayType: range } },
    ], controller.signal).then((res) => {
      if (controller.signal.aborted) return;
      setResults(res.results);
      setLoading(false);
    }, (err: unknown) => {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : "读取快手创作者中心数据失败。");
      setResults(null);
      setLoading(false);
    });
    return () => controller.abort();
  }, [accountId, connection]);

  useEffect(() => load(dayType), [dayType, load]);

  const [userRes, overviewRes, workRes, fansRes, portraitRes] = results ?? [];
  const userInfo = asRecord(asRecord(userRes?.data).data ?? userRes?.data);
  const overviewTiles = overviewRes?.ok && overviewRes.data ? extractMetrics(overviewRes.data) : [];
  const fansTiles = fansRes?.ok && fansRes.data ? extractMetrics(fansRes.data) : [];
  const works = workRes?.ok && workRes.data ? extractWorks(workRes.data) : [];
  const portraitRows = portraitRes?.ok && portraitRes.data ? extractPortraitRows(portraitRes.data) : [];

  return (
    <ScrollView testID="kuaishou-creator-workspace" style={{ flex: 1 }} contentContainerStyle={style.page}>
      <Panel
        title="快手创作者中心（只读）"
        subtitle={strOf(userInfo.userName ?? userInfo.nickname) ? `账号：${strOf(userInfo.userName ?? userInfo.nickname)}` : "cp.kuaishou.com 白名单只读查询"}
        extra={
          <View style={kit.row}>
            <Segmented
              small
              value={dayType}
              options={[{ value: 7 as DayRange, label: "近 7 天" }, { value: 14 as DayRange, label: "近 14 天" }, { value: 30 as DayRange, label: "近 30 天" }]}
              onChange={setDayType}
            />
            <SmallButton label="刷新" disabled={loading} onPress={() => void load(dayType)}>
              <RefreshCw size={14} color={color.text} />
            </SmallButton>
            <SmallButton label="管理账号" onPress={onManageAccount}>
              <Settings size={14} color={color.text} />
            </SmallButton>
          </View>
        }
      >
        <Text style={kit.muted}>仅调用白名单内的创作者只读数据接口，不执行发布、编辑、删除或回复操作。</Text>
        {loading ? <Loading label="正在读取快手创作者中心数据" /> : null}
        {error ? (
          <View style={{ gap: 10 }}>
            <ErrorLine text={error} onRetry={() => void load(dayType)} />
            <View style={kit.row}>
              {onOpenKuaishou ? <SmallButton label="前往快手同步与登录" onPress={onOpenKuaishou} /> : null}
              <SmallButton label="连接与采集" onPress={onOpenSettings} />
            </View>
          </View>
        ) : null}
      </Panel>

      {!loading && !error ? (
        <>
          <Panel title="经营概览" subtitle={`近 ${dayType} 天`}>
            {overviewTiles.length ? (
              <View style={kit.grid}>
                {overviewTiles.map((tile) => (
                  <MetricTile key={tile.label} label={tile.label} value={tile.value} />
                ))}
              </View>
            ) : (
              <Empty small text={overviewRes?.ok === false ? "概览接口暂未返回数据，请确认已同步 cp.kuaishou.com 登录态。" : "暂无概览指标。"} />
            )}
          </Panel>

          <Panel
            title="作品表现"
            subtitle={works.length ? `最近 ${works.length} 条作品` : undefined}
            extra={works.length ? (
              <ExportButton
                build={async () => ({
                  fileName: `kuaishou-works-${dayType}d.csv`,
                  rows: [
                    ["作品 ID", "标题", "播放量", "点赞数", "评论数"],
                    ...works.map((work) => [work.id, work.title, work.plays ?? "", work.likes ?? "", work.comments ?? ""]),
                  ],
                })}
              />
            ) : null}
          >
            {works.length ? (
              <View style={styles.table}>
                <View style={[styles.row, styles.headRow]}>
                  <Text style={[kit.muted, styles.titleCol]}>作品标题</Text>
                  <Text style={[kit.muted, styles.numCol]}>播放</Text>
                  <Text style={[kit.muted, styles.numCol]}>点赞</Text>
                  <Text style={[kit.muted, styles.numCol]}>评论</Text>
                </View>
                {works.map((work) => (
                  <View key={work.id} style={styles.row}>
                    <Text numberOfLines={1} style={[kit.body, styles.titleCol]}>{work.title}</Text>
                    <Text style={[kit.strong, styles.numCol]}>{formatKuaishouCount(work.plays)}</Text>
                    <Text style={[kit.strong, styles.numCol]}>{formatKuaishouCount(work.likes)}</Text>
                    <Text style={[kit.strong, styles.numCol]}>{formatKuaishouCount(work.comments)}</Text>
                  </View>
                ))}
              </View>
            ) : (
              <Empty small text="暂无创作者作品列表数据。" />
            )}
          </Panel>

          <View style={kit.columns}>
            <Panel title="粉丝趋势" style={kit.column}>
              {fansTiles.length ? (
                <View style={kit.grid}>
                  {fansTiles.map((tile) => (
                    <MetricTile key={tile.label} label={tile.label} value={tile.value} />
                  ))}
                </View>
              ) : (
                <Empty small text="暂无粉丝概览数据。" />
              )}
            </Panel>
            <Panel title="粉丝画像" style={kit.column}>
              {portraitRows.length ? (
                <RankTable headers={["维度", "占比 / 数值"]} rows={portraitRows} ranked maxHeight={260} />
              ) : (
                <Empty small text="暂无粉丝画像分布数据。" />
              )}
            </Panel>
          </View>
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  table: { gap: 2 },
  headRow: { borderBottomColor: color.border },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: color.borderSoft },
  titleCol: { flex: 1 },
  numCol: { width: 72, textAlign: "right" },
});
