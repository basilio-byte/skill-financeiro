import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { toZonedTime } from "date-fns-tz";
import { APP_TZ, agoraNoRelogioDoApp, getPeriodBounds, shiftPeriodKey, todayKey } from "@/lib/dates";
import { computeAutoSyncWindow, computeCarenciaWindow } from "@/lib/scheduler/auto-sync-window";
import { periodoCorrente } from "@/lib/clickup/periodo-corrente";
import { fracaoDecorrida, mesesDoPeriodo, periodoCorrenteDasMetas, trimestresDoPeriodo } from "@/lib/metas/periodo";
import { mesesNoIntervalo } from "@/lib/categorization/mes-credito";
import { prepararRodada } from "@/lib/categorization/preparar";
import { montarAlertas } from "@/lib/categorization/importacao-regras";
import { montarXlsx } from "@/lib/conexa-web/exports-completos";
import { money } from "@/lib/money";

/**
 * Virada de ano (auditoria de dezembro/2026): o painel precisa atravessar 31/12 → 01/01, e os anos seguintes,
 * com o relógio REAL andando, sem que ninguém passe data nenhuma. Por isso os testes congelam o relógio
 * (`vi.useFakeTimers`) e chamam as funções SEM argumento, que é como a produção as chama.
 *
 * E em QUALQUER fuso do processo. Até dezembro/2026 vários pontos só funcionavam com o servidor em UTC, e a
 * produção roda num fuso UTC-3 (medido em 01/12/2026). Nas últimas 3 h de cada dia a rodada aceitava crédito
 * datado de amanhã; na última noite de novembro ela rodou como "01/11 a 01/12", reivindicando dezembro em
 * `mesesNoIntervalo`; e nas últimas 3 h de 31/12 a tela Metas abriria em 2027. Ver `agoraNoRelogioDoApp`
 * (dates.ts). Os fusos abaixo cobrem UTC, o do app (o mesmo deslocamento da produção), um com horário de verão
 * atrás de UTC (o de quem desenvolve) e um à frente de UTC.
 *
 * Cada arquivo de teste roda em processo próprio, então trocar `process.env.TZ` aqui não vaza para os outros.
 * O Node aplica a troca na hora; `delete process.env.TZ` NÃO volta ao fuso do sistema (medido), por isso o
 * fuso original é restaurado por nome.
 */

const FUSOS_DO_PROCESSO = ["UTC", "America/Fortaleza", "America/Sao_Paulo", "America/Los_Angeles", "Asia/Tokyo"];
const FUSO_ORIGINAL = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Congela o relógio no instante dado (só `Date`: timers continuam reais). */
const em = (instanteUtc: string) => {
  vi.useRealTimers();
  vi.useFakeTimers({ now: new Date(instanteUtc), toFake: ["Date"] });
};
const iso = (d: Date) => d.toISOString();
const dia = (d: Date) => d.toISOString().slice(0, 10);

/** Instante UTC em que o relógio de Natal (UTC-3, sem horário de verão) marca `aaaa-mm-ddThh:mm`. */
const natal = (paredeLocal: string) => new Date(`${paredeLocal}:00.000-03:00`).toISOString();

afterEach(() => vi.useRealTimers());
afterAll(() => {
  process.env.TZ = FUSO_ORIGINAL;
});

describe("agoraNoRelogioDoApp: em UTC é idêntico ao valor de antes (servidor em UTC não muda)", () => {
  beforeAll(() => {
    process.env.TZ = "UTC";
  });

  it("a cada 7 minutos ao longo da virada, e em instantes de anos à frente", () => {
    const inicio = Date.parse("2026-12-31T00:00:00Z");
    const instantes: Date[] = [];
    for (let t = inicio; t < inicio + 2 * 86_400_000; t += 7 * 60_000) instantes.push(new Date(t));
    for (const s of ["2027-02-28T23:59:59.999Z", "2028-02-29T12:00:00Z", "2031-06-15T15:00:00Z", "2045-12-31T23:59:00Z"]) instantes.push(new Date(s));
    for (const i of instantes) {
      // `toZonedTime` é o que `nowInAppTz()` fazia, e o que estes pontos usavam antes.
      expect(agoraNoRelogioDoApp(i).getTime()).toBe(toZonedTime(i, APP_TZ).getTime());
    }
  });
});

describe.each(FUSOS_DO_PROCESSO)("servidor com TZ=%s", (fuso) => {
  beforeAll(() => {
    process.env.TZ = fuso;
  });

  it("o relógio de parede do app não depende do fuso do processo", () => {
    expect(iso(agoraNoRelogioDoApp(new Date(natal("2026-12-31T23:30"))))).toBe("2026-12-31T23:30:00.000Z");
    expect(iso(agoraNoRelogioDoApp(new Date(natal("2027-01-01T00:05"))))).toBe("2027-01-01T00:05:00.000Z");
  });

  it("31/12/2026 às 23:30 em Natal (já 2027 em UTC): tudo ainda é dezembro", () => {
    em(natal("2026-12-31T23:30"));
    expect(todayKey()).toBe("2026-12-31");

    const auto = computeAutoSyncWindow();
    expect(dia(auto.periodoInicio)).toBe("2026-12-01");
    expect(iso(auto.periodoFim)).toBe("2026-12-31T23:30:00.000Z");
    // A rodada de dezembro tem autoridade SÓ sobre dezembro (limpeza de órfãs, ADR-0029).
    expect(mesesNoIntervalo(auto.periodoInicio, auto.periodoFim)).toEqual(["2026-12"]);
    expect(computeCarenciaWindow()).toBeNull();

    const clickup = periodoCorrente();
    expect([clickup.ano, clickup.mes, dia(clickup.fromDate), dia(clickup.toDateExclusive)]).toEqual([2026, 12, "2026-12-01", "2027-01-01"]);

    expect(periodoCorrenteDasMetas()).toEqual({ ano: 2026, trimestre: "2026-Q4", mes: "2026-12" });
    const fracaoDoMes = fracaoDecorrida(getPeriodBounds("month"), agoraNoRelogioDoApp());
    expect(fracaoDoMes).not.toBeNull();
    expect(fracaoDoMes!).toBeGreaterThan(0.99);
    expect(fracaoDoMes!).toBeLessThan(1);
    expect(fracaoDecorrida(getPeriodBounds("year"), agoraNoRelogioDoApp())).toBeLessThan(1);

    expect(`${getPeriodBounds("year").fromKey}..${getPeriodBounds("year").toKey}`).toBe("2026-01-01..2026-12-31");
    expect(`${getPeriodBounds("quarter").fromKey}..${getPeriodBounds("quarter").toKey}`).toBe("2026-10-01..2026-12-31");
    expect(`${getPeriodBounds("week").fromKey}..${getPeriodBounds("week").toKey}`).toBe("2026-12-28..2027-01-03");
  });

  it("31/12 às 23:30: uma Data de Crédito de 01/01 NÃO entra como receita de dezembro", () => {
    em(natal("2026-12-31T23:30"));
    const cabecalho = ["ID", "Status", "Valor Bruto", "Valor Recebido", "Data Crédito"];
    const contasReceber = montarXlsx("Contas a Receber", cabecalho, [
      ["1", "Quitada", "100.00", "100.00", "31/12/2026"],
      ["2", "Quitada", "70.00", "70.00", "01/01/2027"],
    ]);
    const listarVendas = montarXlsx("Listar Vendas", ["ID Fatura", "Status"], []);
    const { periodoInicio, periodoFim } = computeAutoSyncWindow();

    const r = prepararRodada({ contasReceber, listarVendas, periodoInicio, periodoFim, rules: [] });

    expect(r.crRows.map((c) => c.id)).toEqual([1]);
    expect(r.somaValorRecebidoCR.toFixed(2)).toBe("100.00");
    expect(iso(r.periodoFimEfetivo)).toBe("2026-12-31T23:30:00.000Z");
  });

  it("31/12 às 22:00: importar um período que termina amanhã avisa que o fim é depois de hoje", () => {
    em(natal("2026-12-31T22:00"));
    const alertas = montarAlertas({
      inicio: new Date("2026-12-01T00:00:00Z"),
      fim: new Date("2027-01-01T00:00:00Z"),
      hoje: agoraNoRelogioDoApp(),
      faturasAceitas: 1,
      conferencia: money(0),
      removidas: 0,
      removidasValor: money(0),
      preservadasPorRevisao: 0,
      semCategoria: { linhas: 0, total: money(0) },
      meses: [],
    });
    expect(alertas.some((a) => a.texto.includes("depois de hoje"))).toBe(true);
  });

  it("01/01/2027 às 00:05 em Natal: janeiro novo, e dezembro/2026 na carência", () => {
    em(natal("2027-01-01T00:05"));
    expect(todayKey()).toBe("2027-01-01");

    const auto = computeAutoSyncWindow();
    expect(dia(auto.periodoInicio)).toBe("2027-01-01");
    expect(iso(auto.periodoFim)).toBe("2027-01-01T00:05:00.000Z");
    expect(mesesNoIntervalo(auto.periodoInicio, auto.periodoFim)).toEqual(["2027-01"]);

    const carencia = computeCarenciaWindow();
    expect(carencia && `${dia(carencia.periodoInicio)}..${dia(carencia.periodoFim)}`).toBe("2026-12-01..2026-12-31");
    expect(mesesNoIntervalo(carencia!.periodoInicio, carencia!.periodoFim)).toEqual(["2026-12"]);

    const clickup = periodoCorrente();
    expect([clickup.ano, clickup.mes, dia(clickup.fromDate), dia(clickup.toDateExclusive)]).toEqual([2027, 1, "2027-01-01", "2027-02-01"]);

    expect(periodoCorrenteDasMetas()).toEqual({ ano: 2027, trimestre: "2027-Q1", mes: "2027-01" });
    const fracaoDoMes = fracaoDecorrida(getPeriodBounds("month"), agoraNoRelogioDoApp());
    expect(fracaoDoMes).not.toBeNull();
    expect(fracaoDoMes!).toBeGreaterThan(0);
    expect(fracaoDoMes!).toBeLessThan(0.001);

    expect(`${getPeriodBounds("year").fromKey}..${getPeriodBounds("year").toKey}`).toBe("2027-01-01..2027-12-31");
  });

  it("a carência de dezembro vai até 10/01 às 23:59 e acaba em 11/01", () => {
    em(natal("2027-01-10T23:59"));
    const ultimoDia = computeCarenciaWindow();
    expect(ultimoDia && dia(ultimoDia.periodoInicio)).toBe("2026-12-01");
    em(natal("2027-01-11T00:01"));
    expect(computeCarenciaWindow()).toBeNull();
  });

  it("fevereiro bissexto: 29/02/2028 é do mês, e a carência de março cobre até 29/02", () => {
    em(natal("2028-02-29T23:30"));
    expect(iso(computeAutoSyncWindow().periodoFim)).toBe("2028-02-29T23:30:00.000Z");
    em(natal("2028-03-01T00:05"));
    const carencia = computeCarenciaWindow();
    expect(carencia && `${dia(carencia.periodoInicio)}..${dia(carencia.periodoFim)}`).toBe("2028-02-01..2028-02-29");
  });

  it.each(Array.from({ length: 19 }, (_, i) => 2027 + i))("virada para %i", (ano) => {
    em(natal(`${ano - 1}-12-31T23:30`));
    expect(todayKey()).toBe(`${ano - 1}-12-31`);
    expect(dia(computeAutoSyncWindow().periodoInicio)).toBe(`${ano - 1}-12-01`);
    expect(dia(computeAutoSyncWindow().periodoFim)).toBe(`${ano - 1}-12-31`);
    expect(periodoCorrenteDasMetas().ano).toBe(ano - 1);

    em(natal(`${ano}-01-01T00:05`));
    const auto = computeAutoSyncWindow();
    expect(dia(auto.periodoInicio)).toBe(`${ano}-01-01`);
    expect(dia(auto.periodoFim)).toBe(`${ano}-01-01`);
    const carencia = computeCarenciaWindow();
    expect(carencia && `${dia(carencia.periodoInicio)}..${dia(carencia.periodoFim)}`).toBe(`${ano - 1}-12-01..${ano - 1}-12-31`);
    const clickup = periodoCorrente();
    expect([clickup.ano, clickup.mes]).toEqual([ano, 1]);
    expect(periodoCorrenteDasMetas()).toEqual({ ano, trimestre: `${ano}-Q1`, mes: `${ano}-01` });
  });

  it("navegação e chaves que cruzam o ano", () => {
    expect(shiftPeriodKey("2027-01-01", "month", -1)).toBe("2026-12-01");
    expect(shiftPeriodKey("2026-12-01", "month", 1)).toBe("2027-01-01");
    expect(shiftPeriodKey("2027-01-01", "quarter", -1)).toBe("2026-10-01");
    expect(shiftPeriodKey("2027-01-01", "semester", -1)).toBe("2026-07-01");
    expect(shiftPeriodKey("2026-12-28", "week", 1)).toBe("2027-01-04");
    expect(mesesNoIntervalo(new Date("2026-12-15T00:00:00Z"), new Date("2027-01-05T00:00:00Z"))).toEqual(["2026-12", "2027-01"]);
    expect(trimestresDoPeriodo(getPeriodBounds("year", "2027-01-01"))).toEqual(["2027-Q1", "2027-Q2", "2027-Q3", "2027-Q4"]);
    expect(mesesDoPeriodo(getPeriodBounds("year", "2027-01-01"))[0]).toBe("2027-01");
    expect(getPeriodBounds("quarter", "2026-12-31").label).toBe("4º trimestre de 2026");
    expect(getPeriodBounds("month", "2027-01-15").label).toBe("janeiro de 2027");
  });
});
