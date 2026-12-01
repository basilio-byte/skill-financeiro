import Link from "next/link";
import type { Metadata } from "next";
import { buildOverview } from "@/lib/reports/overview";
import { buildMetas } from "@/lib/metas/metas";
import { MetasPanel } from "@/components/metas-panel";
import { APP_TZ, PERIOD_KINDS, agoraNoRelogioDoApp, comInicialMaiuscula, type PeriodKind } from "@/lib/dates";
import { formatBRL, formatPercent } from "@/lib/money";
import { Card, SectionTitle } from "@/components/ui";
import { KpiCard, KpiStrip } from "@/components/kpi-card";
import { PageHeader } from "@/components/page-header";
import { AJUDA_ORIGEM, ROTULO_ORIGEM, Selo, tomDaOrigem, tomDoStatus } from "@/components/selo";
import { ChartCard } from "@/components/charts/chart-card";
import { PeriodBarChart } from "@/components/charts/period-bar-chart";
import { BreakdownList } from "@/components/breakdown-list";
import { ConfidenceBreakdown } from "@/components/confidence-breakdown";
import { PeriodControls } from "@/components/period-controls";

export const metadata: Metadata = { title: "Panorama" };

/**
 * Datas do PERÍODO coberto pela rodada — vêm de campos de data pura, por isso
 * formatadas em UTC (formatar no fuso local faria o dia 1 aparecer como o
 * último dia do mês anterior).
 */
function fmtDate(d: Date): string {
  return d.toLocaleDateString("pt-BR", { timeZone: "UTC" });
}

/**
 * QUANDO a rodada aconteceu — timestamp real, então formatado no fuso do app
 * (mesmo padrão de /integracoes/clickup). Sem a hora não dá pra distinguir as
 * várias sincronizações automáticas de um mesmo dia, que é justamente o que se
 * quer saber ao olhar esta tabela.
 */
function fmtDataHora(d: Date): string {
  return d.toLocaleString("pt-BR", { timeZone: APP_TZ });
}

const STATUS_LABEL: Record<string, string> = { RUNNING: "Sincronizando", DONE: "Concluída", FAILED: "Falhou" };

const VALID_KINDS = PERIOD_KINDS.map((k) => k.value);

export default async function PanoramaPage({
  searchParams,
}: {
  searchParams: Promise<{ g?: string; ref?: string }>;
}) {
  const sp = await searchParams;
  const kind: PeriodKind = (VALID_KINDS as string[]).includes(sp.g ?? "") ? (sp.g as PeriodKind) : "month";

  const report = await buildOverview(kind, sp.ref);
  // O ritmo esperado compara `agora` com os limites do período (datas puras em UTC): precisa do relógio
  // de parede em UTC, não de `nowInAppTz()` — ver `agoraNoRelogioDoApp` (dates.ts). Já vem no fuso do app:
  // não re-fusar (ver o bug crítico de fuso duplo em auto-sync-window.ts).
  const metas = await buildMetas(report.periodo, agoraNoRelogioDoApp());

  return (
    <div className="flex flex-col gap-6">
      {/* Não usar `capitalize`: maiúscula CADA palavra ("Julho De 2026"). */}
      <PageHeader
        titulo="Panorama"
        descricao={comInicialMaiuscula(report.periodo.label)}
        acao={<PeriodControls kind={kind} fromKey={report.periodo.fromKey} />}
      />

      {/* KPIs */}
      <KpiStrip>
        <KpiCard
          label="Total recebido no período"
          amount={report.totalRecebidoPeriodo}
          tone="positive"
          hint="por Data de Crédito da Cobrança"
        />
        <KpiCard
          label="Sem categoria no período"
          amount={report.totalSemCategoriaPeriodo}
          tone={report.percentualSemCategoria > 0 ? "negative" : "neutral"}
          sublabel={`${formatPercent(report.percentualSemCategoria)} do período`}
          hint="Revisar em /categorias"
        />
        <KpiCard label="Sincronizações concluídas" value={String(report.rodadasConcluidas)} hint="total do sistema" />
        <KpiCard label="Regras de categorização ativas" value={String(report.regrasCadastradas)} />
      </KpiStrip>

      {/* Metas do período — logo abaixo dos KPIs, antes dos detalhamentos */}
      <MetasPanel metas={metas} />

      {/* Tendência — série única (uma matiz, sem legenda) */}
      <ChartCard
        title="Total recebido por período"
        hint={`últimos 12 períodos (${PERIOD_KINDS.find((k) => k.value === kind)?.label.toLowerCase()}) até o selecionado`}
        rows={report.tendencia.map((p) => ({ key: p.label, total: p.total }))}
        columns={[
          { key: "key", label: "Período" },
          { key: "total", label: "Total", money: true },
        ]}
      >
        <PeriodBarChart data={report.tendencia} />
      </ChartCard>

      {/* Breakdowns do período selecionado */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card>
          <SectionTitle hint={formatBRL(report.totalRecebidoPeriodo)}>Receita por categoria</SectionTitle>
          <BreakdownList items={report.porCategoria} emptyLabel="Nenhuma receita categorizada neste período" />
        </Card>
        <Card>
          <SectionTitle>Receita por conta</SectionTitle>
          <BreakdownList items={report.porConta} emptyLabel="Nenhuma receita categorizada neste período" />
        </Card>
        <Card className="lg:col-span-2">
          <SectionTitle hint='quanto da receita veio direto ("N"), rateada entre categorias ("S") ou sem correspondência no Listar Vendas ("Sem LV")'>
            Confiabilidade da categorização
          </SectionTitle>
          <ConfidenceBreakdown data={report.porConfianca} emptyLabel="Nenhuma receita categorizada neste período" />
        </Card>
      </div>

      {/* Últimas sincronizações (histórico geral, não escopado ao período) */}
      <Card>
        <SectionTitle hint={`cada sincronização mostra o total que ELA calculou no momento — pode não bater com o Panorama acima, que reflete sincronizações e revisões manuais feitas depois. ${AJUDA_ORIGEM}`}>
          Últimas sincronizações
        </SectionTitle>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-slate-500">
              <tr>
                <th className="pb-2 pr-4">Quando</th>
                <th className="pb-2 pr-4">Período</th>
                <th className="pb-2 pr-4">Origem</th>
                <th className="pb-2 pr-4">Status</th>
                <th className="pb-2 pr-4 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {report.ultimasRodadas.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top">
                  <td className="py-2 pr-4 tabular-nums">
                    {/* Quando a rodada CONCLUIU; enquanto está rodando, quando começou. */}
                    {fmtDataHora(r.concluidoEm ?? r.iniciadoEm)}
                    {r.concluidoEm === null ? (
                      <span className="block text-xs text-slate-400">iniciada</span>
                    ) : null}
                  </td>
                  <td className="py-2 pr-4">
                    <Link href={`/runs/${r.id}`} className="text-acento-texto hover:underline">
                      {fmtDate(r.periodoInicio)} – {fmtDate(r.periodoFim)}
                    </Link>
                  </td>
                  <td className="py-2 pr-4">
                    <Selo tom={tomDaOrigem(r.origem)}>{ROTULO_ORIGEM[r.origem] ?? r.origem}</Selo>
                  </td>
                  <td className="py-2 pr-4">
                    <Selo tom={tomDoStatus(r.status)}>{STATUS_LABEL[r.status] ?? r.status}</Selo>
                  </td>
                  <td className="tabular py-2 pr-4 text-right">{formatBRL(r.totalRecebido)}</td>
                </tr>
              ))}
              {report.ultimasRodadas.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-slate-400">
                    Nenhuma sincronização ainda —{" "}
                    <Link href="/runs" className="text-acento-texto hover:underline">
                      criar a primeira
                    </Link>
                    .
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <Link href="/runs" className="mt-4 inline-block text-sm font-medium text-acento-texto hover:text-acento-texto">
          Ver todas as sincronizações →
        </Link>
      </Card>
    </div>
  );
}
