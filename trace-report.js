/**
 * Rastreabilidade Completa SIF — GTM Alimentos / MKT
 * 
 * Para SIF (Serviço de Inspeção Federal):
 *   - Ficha técnica do PA (NCM, marca, EAN, shelf life, peso)
 *   - Origem da MP (fornecedor CNPJ, IE, NF, chave NFe)
 *   - Etapas produtivas com operadores e horários
 *   - Consumo detalhado (MP principal + insumos)
 *   - Cálculo de rendimento (MP entrada vs PA saída)
 *   - Destino do PA (cliente, NF, CNPJ, chave NFe)
 * 
 * TOPs:
 *   704/705/706 = Transferência p/ Produção (MP consumida)
 *   707 = Transferência p/ Acabado (PA pronto)
 *   800 = Apontamento de Produção
 *   105 = Retorno Simbólico de MP
 */

import { executarSQL } from './sankhya-api.js'; // mesmo diretório no backend-cloud

// ─── Helpers ──────────────────────────────────────────────────────────────────

function toStrict8(val) {
    if (!val) return null;
    const s = String(val).trim();
    if (s.includes('/')) {
        const p = s.split(' ')[0].split('/');
        if (p.length === 3) return `${p[2].length === 2 ? '20' + p[2] : p[2]}${p[1].padStart(2,'0')}${p[0].padStart(2,'0')}`;
    }
    if (s.includes('-')) return s.split('T')[0].replace(/[^0-9]/g,'').substring(0,8);
    return s.replace(/[^0-9]/g,'').substring(0,8);
}

function parseDateBR(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    const m = s.match(/^(\d{2})(\d{2})(\d{4})/);
    if (m) return `${m[1]}/${m[2]}/${m[3]}`;
    return s;
}

function parseDateTimeBR(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    const parts = s.split(' ');
    const d = parts[0]?.replace(/[^0-9]/g, '') || '';
    const t = parts[1] || '';
    if (d.length === 8) return `${d.slice(0,2)}/${d.slice(2,4)}/${d.slice(4,8)}${t ? ' ' + t.substring(0,5) : ''}`;
    return s;
}

function formatCNPJ(raw) {
    if (!raw) return null;
    const s = String(raw).replace(/\D/g, '');
    if (s.length < 11) return null;
    if (s.length <= 11) return `${s.slice(0,3)}.${s.slice(3,6)}.${s.slice(6,9)}-${s.slice(9)}`;
    const p = s.padStart(14, '0');
    return `${p.slice(0,2)}.${p.slice(2,5)}.${p.slice(5,8)}/${p.slice(8,12)}-${p.slice(12,14)}`;
}

function normalizeControle(raw) {
    if (raw === null || raw === undefined) return '';
    return String(raw).trim().toUpperCase();
}

function formatarOrigemVinculo(raw) {
    const origem = String(raw || '').trim();
    if (!origem) return null;
    if (/^RETROATIVO$/i.test(origem)) return null;

    const matchHeranca = origem.match(/^RETROATIVO_HERANCA_OP[_\s-]*(\d+)$/i)
        || origem.match(/^HERANCA_OP[_\s-]*(\d+)$/i);

    if (matchHeranca) return `OP DE ORIGEM ${matchHeranca[1]}`;
    return origem;
}

function toDateKey(raw) {
    if (!raw) return null;

    const base = String(raw).trim().split(' ')[0];
    if (!base) return null;

    if (base.includes('/')) {
        const p = base.split('/');
        if (p.length === 3) {
            const y = p[2].padStart(4, '0');
            const m = p[1].padStart(2, '0');
            const d = p[0].padStart(2, '0');
            return `${y}${m}${d}`;
        }
    }

    if (base.includes('-')) {
        const p = base.split('-');
        if (p.length === 3) {
            if (p[0].length === 4) {
                return `${p[0]}${p[1].padStart(2, '0')}${p[2].padStart(2, '0')}`;
            }
            return `${p[2]}${p[1].padStart(2, '0')}${p[0].padStart(2, '0')}`;
        }
    }

    const digits = base.replace(/\D/g, '');
    if (digits.length < 8) return null;

    const s = digits.substring(0, 8);
    const ymd = {
        y: Number(s.substring(0, 4)),
        m: Number(s.substring(4, 6)),
        d: Number(s.substring(6, 8))
    };

    if (ymd.y >= 1900 && ymd.m >= 1 && ymd.m <= 12 && ymd.d >= 1 && ymd.d <= 31) {
        return s;
    }

    const dmy = {
        d: Number(s.substring(0, 2)),
        m: Number(s.substring(2, 4)),
        y: Number(s.substring(4, 8))
    };

    if (dmy.y >= 1900 && dmy.m >= 1 && dmy.m <= 12 && dmy.d >= 1 && dmy.d <= 31) {
        return `${dmy.y}${String(dmy.m).padStart(2, '0')}${String(dmy.d).padStart(2, '0')}`;
    }

    return null;
}

function formatDateKeyBR(dateKey) {
    if (!dateKey || String(dateKey).length !== 8) return null;
    const s = String(dateKey);
    return `${s.substring(6, 8)}/${s.substring(4, 6)}/${s.substring(0, 4)}`;
}

function toDateTimeKey(raw) {
    if (!raw) return null;

    const s = String(raw).trim();
    if (!s) return null;

    const dateKey = toDateKey(s);
    if (!dateKey) return null;

    let timePart = '';
    const parts = s.split(' ');

    if (parts.length > 1) {
        timePart = parts.slice(1).join(' ').trim();
    } else {
        const digits = s.replace(/\D/g, '');
        if (digits.length >= 14) {
            timePart = digits.substring(8, 14);
        }
    }

    const timeDigits = timePart.replace(/\D/g, '').padEnd(6, '0').substring(0, 6) || '000000';
    return `${dateKey}${timeDigits}`;
}

function formatDateTimeKeyBR(dateTimeKey) {
    if (!dateTimeKey || String(dateTimeKey).length !== 14) return null;
    const s = String(dateTimeKey);
    return `${s.substring(6, 8)}/${s.substring(4, 6)}/${s.substring(0, 4)} ${s.substring(8, 10)}:${s.substring(10, 12)}`;
}

const TOPS_MP_PRODUCAO = [704, 705, 706];
const TOP_APONTAMENTO = 800;
const TOP_PA_ESTOQUE = 707;
const TOP_RETORNO_MP = 105;

function calcDate3MonthsBefore(yyyymmdd) {
    const y = parseInt(yyyymmdd.substring(0,4));
    const m = parseInt(yyyymmdd.substring(4,6));
    const d = parseInt(yyyymmdd.substring(6,8));
    const dt = new Date(y, m - 4, d); // -3 months
    return `${dt.getFullYear()}${String(dt.getMonth()+1).padStart(2,'0')}${String(dt.getDate()).padStart(2,'0')}`;
}
function nextDay(yyyymmdd) {
    const y = parseInt(yyyymmdd.substring(0,4));
    const m = parseInt(yyyymmdd.substring(4,6));
    const d = parseInt(yyyymmdd.substring(6,8));
    const dt = new Date(y, m - 1, d + 1);
    return `${dt.getFullYear()}${String(dt.getMonth()+1).padStart(2,'0')}${String(dt.getDate()).padStart(2,'0')}`;
}
// ─── 1. Buscar OPs no período ─────────────────────────────────────────────────

async function buscarOPs(d1, d2, codProd, lote, codPrc, codProdMP, idiprocsFixos = null) {
    let where;

    // Modo direto: OPs específicas (vem do rastreio SIF por NF de compra)
    if (idiprocsFixos && idiprocsFixos.length) {
        where = `P.IDIPROC IN (${idiprocsFixos.map(Number).join(',')})`;
    } else {
        where = `P.DHINST >= '${d1}' AND P.DHINST < '${nextDay(d2)}'`;
        if (codProd)    where += ` AND PA.CODPRODPA = ${Number(codProd)}`;
        if (lote)       where += ` AND PA.NROLOTE LIKE '%${String(lote).replace(/'/g, '')}%'`;
        if (codPrc)     where += ` AND PC.CODPRC = ${Number(codPrc)}`;
        // Filtra OPs que receberam ou apontaram esta MP NO PERÍODO DA BUSCA:
        // TOP 704/705/706 = transferência de estoque para produção
        // TOP 800 = apontamento direto de consumo de MP (fluxo sem NF de transferência)
        if (codProdMP)  where += ` AND P.IDIPROC IN (
            SELECT DISTINCT C2.IDIPROC FROM TGFCAB C2
            JOIN TGFITE I2 ON I2.NUNOTA = C2.NUNOTA AND I2.CODPROD = ${Number(codProdMP)}
            WHERE C2.CODTIPOPER IN (704, 705, 706, 800)
            AND C2.DTNEG >= '${d1}' AND C2.DTNEG < '${nextDay(d2)}'
            AND C2.IDIPROC IS NOT NULL
        )`;
    }

    const ops = await executarSQL(`
        SELECT P.IDIPROC, P.NROLOTE AS LOTE_PROC, P.STATUSPROC, P.DHINST, P.DHTERMINO,
               PA.CODPRODPA, PR.DESCRPROD AS NOME_PA, PA.NROLOTE AS LOTE_PA,
               PA.QTDPRODUZIR, PA.CONCLUIDO, PA.DTFAB, PA.DTVAL,
               PC.CODPRC, PC.DESCRABREV AS PROCESSO
        FROM TPRIPROC P
        JOIN TPRIPA PA ON PA.IDIPROC = P.IDIPROC
        JOIN TGFPRO PR ON PR.CODPROD = PA.CODPRODPA
        LEFT JOIN TPRPRC PC ON PC.IDPROC = P.IDPROC
        WHERE ${where}
        ORDER BY P.DHINST DESC
    `);

    return ops.registros || [];
}

// ─── 2. Buscar TODAS as notas vinculadas às OPs via TGFCAB.IDIPROC ───────────

async function buscarNotasOPs(idiprocs) {
    if (!idiprocs.length) return [];
    const res = await executarSQL(`
        SELECT C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.DTNEG, C.DTENTSAI, C.HRENTSAI, C.CODTIPOPER, C.CODPARC,
               C.VLRNOTA, C.STATUSNOTA, C.IDIPROC, C.CODEMP, C.CHAVENFE, C.OBSERVACAO,
               ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO,
               PAR.CGC_CPF AS CNPJ_PARCEIRO
        FROM TGFCAB C
        LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
        WHERE C.IDIPROC IN (${idiprocs.join(',')})
    `);
    return res.registros || [];
}

async function buscarVinculosTprInota(idiprocs) {
    if (!idiprocs.length) return [];
    const res = await executarSQL(`
        SELECT N.IDIPROC,
               N.NUNOTA,
               C.NUMNOTA AS NUMNOTA_ORIG,
               C.DTNEG AS DTNEG_ORIG,
         C.CODTIPOPER AS CODTIPOPER_ORIG,
         C.CHAVENFE AS CHAVENFE_ORIG,
         ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS FORNECEDOR_ORIG,
         PAR.CGC_CPF AS CNPJ_FORNECEDOR_ORIG,
         PAR.IDENTINSCESTAD AS IE_FORNECEDOR_ORIG,
                             IORIG.CODPROD AS CODPROD_ORIG_ITEM,
                             IORIG.QTDNEG AS QTDNEG_ORIG_ITEM,
                             IORIG.CODVOL AS CODVOL_ORIG_ITEM,
               N.AD_LOTEFOR,
               N.AD_CODPRODMP,
               N.AD_QTDVINC,
               N.AD_ORIGEMVINC,
               N.AD_OBSVINC
        FROM TPRINOTA N
        LEFT JOIN TGFCAB C ON C.NUNOTA = N.NUNOTA
     LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
                OUTER APPLY (
                        SELECT TOP 1 I.CODPROD, I.QTDNEG, I.CODVOL, I.SEQUENCIA
                        FROM TGFITE I
                        WHERE I.NUNOTA = N.NUNOTA
                            AND I.SEQUENCIA > 0
                            AND (
                                        (N.AD_CODPRODMP IS NOT NULL AND N.AD_CODPRODMP > 0 AND I.CODPROD = N.AD_CODPRODMP)
                                        OR (N.AD_CODPRODMP IS NULL OR N.AD_CODPRODMP = 0)
                                    )
                        ORDER BY CASE WHEN I.CODPROD = N.AD_CODPRODMP THEN 0 ELSE 1 END,
                                         I.SEQUENCIA
                ) IORIG
        WHERE N.IDIPROC IN (${idiprocs.join(',')})
        ORDER BY N.IDIPROC,
                 CASE WHEN N.AD_OBSVINC IS NULL OR LTRIM(RTRIM(CONVERT(VARCHAR(MAX), N.AD_OBSVINC))) = '' THEN 1 ELSE 0 END,
                 N.NUNOTA DESC
    `);
    return res.registros || [];
}

// ─── 3. Buscar itens dessas notas (em batches) ───────────────────────────────

async function buscarItensNotas(nunotas) {
    if (!nunotas.length) return [];
    let todos = [];
    for (let i = 0; i < nunotas.length; i += 200) {
        const batch = nunotas.slice(i, i + 200);
        const res = await executarSQL(`
            SELECT I.NUNOTA, I.CODPROD, PR.DESCRPROD, I.QTDNEG, I.CODVOL,
                   I.CONTROLE, I.SEQUENCIA, I.CODCFO, I.CODLOCALORIG
            FROM TGFITE I
            JOIN TGFPRO PR ON PR.CODPROD = I.CODPROD
            WHERE I.NUNOTA IN (${batch.join(',')}) AND I.SEQUENCIA > 0
        `);
        todos = todos.concat(res.registros || []);
    }
    return todos;
}

// ─── 4. Detalhes SIF dos produtos (NCM, marca, shelf life, EAN) ─────────────

async function buscarDetalheProdutos(codprods) {
    if (!codprods.length) return {};
    const res = await executarSQL(`
        SELECT CODPROD, DESCRPROD, NCM, MARCA, CODGRUPOPROD,
               PESOBRUTO, PESOLIQ, CODVOL, AD_CODREF,
               SHELFLIFE, SHELFLIFEMIN, CODBARDIFGTIN, REFERENCIA
        FROM TGFPRO WHERE CODPROD IN (${codprods.join(',')})
    `);
    const map = {};
    (res.registros || []).forEach(p => { map[p.CODPROD] = p; });
    return map;
}

// ─── 5. Atividades produtivas com operadores ────────────────────────────────

async function buscarAtividadesCompletas(idiprocs) {
    if (!idiprocs.length) return [];
    const res = await executarSQL(`
        SELECT A.IDIPROC, A.IDIATV, E.DESCRICAO AS ETAPA,
               A.DHINCLUSAO, A.DHACEITE, A.DHINICIO, A.DHFINAL, A.TEMPOGASTOMIN,
               A.CODEXEC, U.NOMEUSU AS EXECUTOR
        FROM TPRIATV A
        JOIN TPREFX E ON E.IDEFX = A.IDEFX
        LEFT JOIN TSIUSU U ON U.CODUSU = A.CODEXEC
        WHERE A.IDIPROC IN (${idiprocs.join(',')})
        ORDER BY A.IDIPROC, A.DHINICIO
    `);
    return res.registros || [];
}

// ─── 6. Entradas de MP (com dados completos do fornecedor) ──────────────────

async function buscarEntradasMP(codProdsMP, dataLimite) {
    if (!codProdsMP.length) return [];

    const res = await executarSQL(`
        SELECT I.CODPROD, PR.DESCRPROD, I.QTDNEG, I.CODVOL, I.CONTROLE,
               C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.DTNEG, C.CODPARC, C.CODTIPOPER,
               C.CHAVENFE,
               ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS FORNECEDOR,
               PAR.CGC_CPF AS CNPJ_FORNECEDOR,
               PAR.IDENTINSCESTAD AS IE_FORNECEDOR
        FROM TGFITE I
        JOIN TGFCAB C ON C.NUNOTA = I.NUNOTA
        JOIN TGFPRO PR ON PR.CODPROD = I.CODPROD
        LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
        WHERE I.CODPROD IN (${codProdsMP.join(',')})
        AND (C.TIPMOV = 'O' OR (C.TIPMOV = 'E' AND C.CODTIPOPER NOT IN (105, 1122)))
        AND I.SEQUENCIA > 0
        AND C.DTNEG <= '${dataLimite}'
        AND C.DTNEG >= '${calcDate3MonthsBefore(dataLimite)}'
        ORDER BY C.DTNEG DESC
    `);

    return res.registros || [];
}

// ─── 7. Estoque Atual por Local (TGFEST) + Endereços WMS (TGWEST) ────────────

async function buscarEstoqueAtual(codProds) {
    if (!codProds.length) return { locaisRows: [], enderecosRows: [] };

    const [locaisRes, enderecosRes] = await Promise.all([
        executarSQL(`
         SELECT E.CODLOCAL, L.DESCRLOCAL, E.CODPROD, P.DESCRPROD,
             E.CONTROLE,
                   E.ESTOQUE, E.RESERVADO, E.WMSBLOQUEADO
            FROM TGFEST E
            JOIN TGFLOC L ON L.CODLOCAL = E.CODLOCAL
            JOIN TGFPRO P ON P.CODPROD = E.CODPROD
            WHERE E.CODPROD IN (${codProds.join(',')})
            AND E.CODLOCAL IN (101, 102, 103, 104)
            AND E.CODEMP = 2
         ORDER BY E.CODPROD, E.CONTROLE, E.CODLOCAL
        `),
        executarSQL(`
            SELECT W.CODPROD, P.DESCRPROD,
             W.CONTROLE,
                   EN.CODEND, EN.ENDERECO, EN.DESCREND,
                   W.ESTOQUE, W.DTVAL
            FROM TGWEST W
            JOIN TGWEND EN ON EN.CODEND = W.CODEND
            JOIN TGFPRO P ON P.CODPROD = W.CODPROD
            WHERE W.CODPROD IN (${codProds.join(',')})
            AND W.ESTOQUE > 0
            AND W.CODEMP = 2
         ORDER BY W.CODPROD, W.CONTROLE, EN.ENDERECO
        `)
    ]);

    return {
        locaisRows: locaisRes.registros || [],
        enderecosRows: enderecosRes.registros || []
    };
}

// ─── 8. Destino PA (retornos + vendas com CNPJ e chave NFe) ────────────────

async function buscarDestinoPA(idiprocs, codProdsPA) {
    if (!idiprocs.length) return { retornos: [], vendas: [] };

    const retRes = await executarSQL(`
        SELECT C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.DTNEG, C.CODTIPOPER, C.CODPARC,
               C.IDIPROC, C.VLRNOTA, C.CHAVENFE,
               ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO,
               PAR.CGC_CPF AS CNPJ_PARCEIRO,
               I.CODPROD, PR.DESCRPROD, I.QTDNEG, I.CODVOL
        FROM TGFCAB C
        JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
        JOIN TGFPRO PR ON PR.CODPROD = I.CODPROD
        LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
        WHERE C.IDIPROC IN (${idiprocs.join(',')})
        AND C.CODTIPOPER = ${TOP_RETORNO_MP} AND I.SEQUENCIA > 0
    `);

    let vendas = [];
    if (codProdsPA.length > 0) {
        const vRes = await executarSQL(`
            SELECT TOP 50
                   C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.DTNEG, C.DTENTSAI, C.HRENTSAI, C.CODTIPOPER, C.CODPARC,
                   C.VLRNOTA, C.CHAVENFE,
                   ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS CLIENTE,
                   PAR.CGC_CPF AS CNPJ_CLIENTE,
                   I.SEQUENCIA, I.CODPROD, PR.DESCRPROD, I.QTDNEG, I.CODVOL, I.CONTROLE
            FROM TGFCAB C
            JOIN TGFITE I ON I.NUNOTA = C.NUNOTA
            JOIN TGFPRO PR ON PR.CODPROD = I.CODPROD
            LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
            WHERE I.CODPROD IN (${codProdsPA.join(',')})
            AND C.TIPMOV = 'V' AND I.SEQUENCIA > 0
            AND C.DTNEG >= '${calcDate3MonthsBefore(new Date().toISOString().slice(0,10).replace(/-/g,''))}'
            ORDER BY C.DTNEG DESC
        `);
        vendas = vRes.registros || [];
    }

    return { retornos: retRes.registros || [], vendas };
}

// ─── MONTAGEM FINAL SIF ──────────────────────────────────────────────────────

export async function gerarDadosRastreabilidade(dtInicio, dtFim, codProd = null, lote = null, codPrc = null, codProdMP = null, idiprocsFixos = null, incluirNumNotasVenda = []) {
    const d1 = toStrict8(dtInicio) || '20260301';
    const d2 = toStrict8(dtFim) || '20260331';

    console.log(`[SIF] Período: ${d1}→${d2} | Produto: ${codProd || 'todos'} | MP: ${codProdMP || 'todos'} | Lote: ${lote || 'todos'} | Processo: ${codPrc || 'todos'} | OPs fixas: ${idiprocsFixos?.join(',') || 'não'} | NFs venda extras: ${(incluirNumNotasVenda || []).join(',') || 'não'}`);

    try {
        // 1. OPs
        const ops = await buscarOPs(d1, d2, codProd, lote, codPrc, codProdMP, idiprocsFixos);
        if (!ops.length) { console.log('[SIF] Nenhuma OP'); return []; }

        const idiprocs = ops.map(o => o.IDIPROC);
        console.log(`[SIF] ${ops.length} OPs`);

        // 2. Notas + Atividades (paralelo)
        const [notas, atividades] = await Promise.all([
            buscarNotasOPs(idiprocs),
            buscarAtividadesCompletas(idiprocs)
        ]);

        const nunotas = [...new Set(notas.map(n => n.NUNOTA))];
        const itens = await buscarItensNotas(nunotas);

        // 3. Indexar
        const itensPorNota = {};
        itens.forEach(i => {
            if (!itensPorNota[i.NUNOTA]) itensPorNota[i.NUNOTA] = [];
            itensPorNota[i.NUNOTA].push(i);
        });

        const notasPorOP = {};
        notas.forEach(n => {
            if (!notasPorOP[n.IDIPROC]) notasPorOP[n.IDIPROC] = { transferenciasMP: [], apontamentos: [], transferenciasPA: [], retornos: [], outros: [] };
            const top = Number(n.CODTIPOPER);
            const g = notasPorOP[n.IDIPROC];
            if (TOPS_MP_PRODUCAO.includes(top)) g.transferenciasMP.push(n);
            else if (top === TOP_APONTAMENTO) g.apontamentos.push(n);
            else if (top === TOP_PA_ESTOQUE) g.transferenciasPA.push(n);
            else if (top === TOP_RETORNO_MP) g.retornos.push(n);
            else g.outros.push(n);
        });

        const vinculosTprInota = await buscarVinculosTprInota(idiprocs);

        // 4. Coletar CODPRODs
        const todosCodsMP = new Set();
        const todosCodsPA = new Set();
        const todosCods = new Set();

        ops.forEach(op => {
            todosCodsPA.add(Number(op.CODPRODPA));
            todosCods.add(Number(op.CODPRODPA));
        });
        ops.forEach(op => {
            const g = notasPorOP[op.IDIPROC];
            if (!g) return;
            g.transferenciasMP.forEach(nota => {
                (itensPorNota[nota.NUNOTA] || []).forEach(i => {
                    todosCodsMP.add(Number(i.CODPROD));
                    todosCods.add(Number(i.CODPROD));
                });
            });
            g.apontamentos.forEach(nota => {
                (itensPorNota[nota.NUNOTA] || []).forEach(i => todosCods.add(Number(i.CODPROD)));
            });
        });

        vinculosTprInota.forEach(v => {
            const codMpVinc = Number(v.AD_CODPRODMP || 0);
            if (codMpVinc > 0) {
                todosCodsMP.add(codMpVinc);
                todosCods.add(codMpVinc);
            }
        });

        // 5. Dados complementares (paralelo)
        const [entradasMP, destino, prodDetalhe, estoqueRows] = await Promise.all([
            buscarEntradasMP([...todosCodsMP], d2),
            buscarDestinoPA(idiprocs, [...todosCodsPA]),
            buscarDetalheProdutos([...todosCods]),
            buscarEstoqueAtual([...todosCods])
        ]);

        // Indexar
        const entradasPorProd = {};
        entradasMP.forEach(e => {
            if (!entradasPorProd[e.CODPROD]) entradasPorProd[e.CODPROD] = [];
            entradasPorProd[e.CODPROD].push(e);
        });

        const atvPorOP = {};
        atividades.forEach(a => {
            if (!atvPorOP[a.IDIPROC]) atvPorOP[a.IDIPROC] = [];
            atvPorOP[a.IDIPROC].push(a);
        });

        const retornosPorOP = {};
        destino.retornos.forEach(r => {
            if (!retornosPorOP[r.IDIPROC]) retornosPorOP[r.IDIPROC] = [];
            retornosPorOP[r.IDIPROC].push(r);
        });

        const vendasPorProd = {};
        destino.vendas.forEach(v => {
            if (!vendasPorProd[v.CODPROD]) vendasPorProd[v.CODPROD] = [];
            vendasPorProd[v.CODPROD].push(v);
        });

        const vinculoPorOP = {};
        vinculosTprInota.forEach(v => {
            if (!vinculoPorOP[v.IDIPROC]) vinculoPorOP[v.IDIPROC] = v;
        });

        const incluirNumNotasVendaSet = new Set((incluirNumNotasVenda || []).map(Number).filter(n => Number.isInteger(n) && n > 0));

        // Indexar estoque por produto (fallback) e por produto+lote fornecedor.
        const estoquePorProd = {};
        const estoquePorProdLote = {};
        const localNomes = { 101: 'Matéria-Prima', 102: 'Em Processo', 103: 'Produto Acabado', 104: 'Produto Processado' };

        const acumularLocal = (bucket, e) => {
            const codLocal = Number(e.CODLOCAL);
            if (!bucket[codLocal]) {
                bucket[codLocal] = {
                    codLocal,
                    descrLocal: localNomes[codLocal] || e.DESCRLOCAL?.trim(),
                    estoque: 0,
                    reservado: 0,
                    bloqueado: false
                };
            }
            bucket[codLocal].estoque += Number(e.ESTOQUE || 0);
            bucket[codLocal].reservado += Number(e.RESERVADO || 0);
            bucket[codLocal].bloqueado = bucket[codLocal].bloqueado || e.WMSBLOQUEADO === 'S';
        };

        estoqueRows.locaisRows.forEach(e => {
            const codProd = Number(e.CODPROD);
            const loteKey = normalizeControle(e.CONTROLE);

            if (!estoquePorProd[codProd]) estoquePorProd[codProd] = {};
            acumularLocal(estoquePorProd[codProd], e);

            if (!estoquePorProdLote[codProd]) estoquePorProdLote[codProd] = {};
            if (!estoquePorProdLote[codProd][loteKey]) estoquePorProdLote[codProd][loteKey] = {};
            acumularLocal(estoquePorProdLote[codProd][loteKey], e);
        });

        // Indexar endereços WMS por produto (fallback) e por produto+lote fornecedor.
        const enderecosPorProd = {};
        const enderecosPorProdLote = {};
        estoqueRows.enderecosRows.forEach(e => {
            const codProd = Number(e.CODPROD);
            const loteKey = normalizeControle(e.CONTROLE);
            const endereco = {
                codEnd: e.CODEND,
                endereco: e.ENDERECO?.trim(),
                descrEnd: e.DESCREND?.trim(),
                estoque: Number(e.ESTOQUE || 0),
                dtVal: parseDateBR(e.DTVAL)
            };

            if (!enderecosPorProd[codProd]) enderecosPorProd[codProd] = [];
            enderecosPorProd[codProd].push(endereco);

            if (!enderecosPorProdLote[codProd]) enderecosPorProdLote[codProd] = {};
            if (!enderecosPorProdLote[codProd][loteKey]) enderecosPorProdLote[codProd][loteKey] = [];
            enderecosPorProdLote[codProd][loteKey].push(endereco);
        });

        // ─── 6. Montar resultado ────────────────────────────────────────

        const statusMap = { 'A': 'Em Andamento', 'F': 'Finalizada', 'C': 'Cancelada', 'P': 'Planejada', 'I': 'Iniciada' };

        const resultado = ops.map(op => {
            const g = notasPorOP[op.IDIPROC] || { transferenciasMP: [], apontamentos: [], transferenciasPA: [], retornos: [], outros: [] };
            const codPA = Number(op.CODPRODPA);
            const detPA = prodDetalhe[codPA] || {};
            const vinculoTpri = vinculoPorOP[op.IDIPROC] || null;
            const obsVinculo = vinculoTpri?.AD_OBSVINC ? String(vinculoTpri.AD_OBSVINC).trim() : null;
            const origemVinculo = formatarOrigemVinculo(vinculoTpri?.AD_ORIGEMVINC);
            const loteOrigem = vinculoTpri?.AD_LOTEFOR ? String(vinculoTpri.AD_LOTEFOR).trim() : null;
            const notaOrigem = vinculoTpri?.NUMNOTA_ORIG ?? null;
            const nunotaOrigem = vinculoTpri?.NUNOTA ?? null;
            const codProdMpVinculo = Number(vinculoTpri?.AD_CODPRODMP || 0) || null;
            const loteOrigemKey = normalizeControle(loteOrigem);

            // ── MPs consumidas (TOP 704/705/706) ──
            const mpsConsumidas = {};
            g.transferenciasMP.forEach(nota => {
                (itensPorNota[nota.NUNOTA] || []).forEach(item => {
                    const k = item.CODPROD;
                    if (!mpsConsumidas[k]) {
                        const det = prodDetalhe[k] || {};
                        mpsConsumidas[k] = {
                            codProd: item.CODPROD, nome: item.DESCRPROD,
                            ncm: det.NCM || null,
                            qtdTotal: 0, unidade: item.CODVOL, notas: [], origem: null
                        };
                    }
                    mpsConsumidas[k].qtdTotal += Number(item.QTDNEG || 0);
                    mpsConsumidas[k].notas.push({
                        nunota: nota.NUNOTA, numNota: nota.NUMNOTA,
                        data: parseDateBR(nota.DTNEG), top: nota.CODTIPOPER,
                        qtd: Number(item.QTDNEG || 0)
                    });
                });
            });

            // Match MP → nota de entrada (origem)
            const dataOPKey = toDateKey(op.DHINST) || d2;
            Object.values(mpsConsumidas).forEach(mp => {
                const isMPVinculada = codProdMpVinculo && Number(codProdMpVinculo) === Number(mp.codProd);

                // Quando houver vínculo documental da OP (TPRINOTA), ele prevalece como origem da MP vinculada.
                if (isMPVinculada && vinculoTpri?.NUNOTA) {
                    const qtdItemOrigem = Number(vinculoTpri.QTDNEG_ORIG_ITEM || 0);
                    const codProdItemOrigem = Number(vinculoTpri.CODPROD_ORIG_ITEM || 0);
                    const qtdEntradaOrigem = (codProdItemOrigem > 0 && codProdItemOrigem === Number(mp.codProd))
                        ? qtdItemOrigem
                        : 0;

                    mp.origem = {
                        nunota: vinculoTpri.NUNOTA,
                        numNota: vinculoTpri.NUMNOTA_ORIG,
                        data: parseDateBR(vinculoTpri.DTNEG_ORIG),
                        fornecedor: vinculoTpri.FORNECEDOR_ORIG || 'N/A',
                        cnpj: formatCNPJ(vinculoTpri.CNPJ_FORNECEDOR_ORIG),
                        ie: vinculoTpri.IE_FORNECEDOR_ORIG?.trim() || null,
                        chavenfe: vinculoTpri.CHAVENFE_ORIG?.trim() || null,
                        qtdEntrada: qtdEntradaOrigem > 0 ? qtdEntradaOrigem : Number(vinculoTpri.AD_QTDVINC || 0),
                        top: vinculoTpri.CODTIPOPER_ORIG
                    };
                    return;
                }

                const entradas = entradasPorProd[mp.codProd] || [];
                const match = entradas.find(e => {
                    const dtEntradaKey = toDateKey(e.DTNEG);
                    return dtEntradaKey && dataOPKey && dtEntradaKey <= dataOPKey;
                }) || entradas[0];
                if (match) {
                    mp.origem = {
                        nunota: match.NUNOTA, numNota: match.NUMNOTA,
                        data: parseDateBR(match.DTNEG),
                        fornecedor: match.FORNECEDOR || 'N/A',
                        cnpj: formatCNPJ(match.CNPJ_FORNECEDOR),
                        ie: match.IE_FORNECEDOR?.trim() || null,
                        chavenfe: match.CHAVENFE?.trim() || null,
                        qtdEntrada: Number(match.QTDNEG || 0), top: match.CODTIPOPER
                    };
                }
            });

            // ── Apontamentos classificados ──
            let kgMPConsumida = 0;
            let kgPAProduzida = 0;
            const insumosMap = {};
            const consumoMPPorCod = {};
            const apontamentos = [];

            g.apontamentos.forEach(nota => {
                const itensNota = itensPorNota[nota.NUNOTA] || [];
                const cats = { mp: [], pa: [], insumos: [] };

                itensNota.forEach(item => {
                    const cod = Number(item.CODPROD);
                    const qtd = Number(item.QTDNEG || 0);

                    if (cod === codPA) {
                        kgPAProduzida += qtd;
                        cats.pa.push({ codProd: cod, nome: item.DESCRPROD, qtd, unid: item.CODVOL });
                    } else if (todosCodsMP.has(cod)) {
                        kgMPConsumida += qtd;
                        consumoMPPorCod[cod] = Number(consumoMPPorCod[cod] || 0) + qtd;
                        cats.mp.push({ codProd: cod, nome: item.DESCRPROD, qtd, unid: item.CODVOL });
                    } else {
                        cats.insumos.push({ codProd: cod, nome: item.DESCRPROD, qtd, unid: item.CODVOL });
                        if (!insumosMap[cod]) insumosMap[cod] = { codProd: cod, nome: item.DESCRPROD, qtdTotal: 0, unidade: item.CODVOL };
                        insumosMap[cod].qtdTotal += qtd;
                    }
                });

                apontamentos.push({
                    nunota: nota.NUNOTA, numNota: nota.NUMNOTA, data: parseDateBR(nota.DTNEG),
                    itens: cats
                });
            });

            // ── Etapas produtivas ──
            const etapas = (atvPorOP[op.IDIPROC] || []).map(a => ({
                etapa: a.ETAPA,
                executor: a.EXECUTOR?.trim() || null,
                inicio: parseDateTimeBR(a.DHINICIO),
                fim: parseDateTimeBR(a.DHFINAL),
                minutos: Number(a.TEMPOGASTOMIN || 0),
                status: a.DHFINAL ? 'Concluída' : (a.DHINICIO ? 'Em Curso' : 'Aguardando')
            }));

            const qtdConsumidaMPVinculoNestaOP = codProdMpVinculo
                ? Number(consumoMPPorCod[codProdMpVinculo] || 0)
                : 0;

            // ── Transferências PA (TOP 707) ──
            let kgTransferido = 0;
            const transferenciasPA = [];
            const eventosTransferenciaPA = [];
            const sortKeyMov = (dtKey, nunota, sequencia = 0) => `${dtKey || '00000000000000'}-${String(nunota || 0).padStart(12, '0')}-${String(sequencia || 0).padStart(6, '0')}`;

            g.transferenciasPA.forEach(nota => {
                const itensNota = (itensPorNota[nota.NUNOTA] || []).filter(i => Number(i.CODPROD) === codPA);
                const dtMovKey = toDateTimeKey(nota.HRENTSAI) || toDateTimeKey(nota.DTENTSAI) || toDateTimeKey(nota.DTNEG);

                itensNota.forEach(item => {
                    const qtdItem = Number(item.QTDNEG || 0);
                    kgTransferido += qtdItem;
                    eventosTransferenciaPA.push({
                        dtKey: dtMovKey,
                        nunota: nota.NUNOTA,
                        sequencia: Number(item.SEQUENCIA || 0),
                        qtd: qtdItem
                    });
                });

                transferenciasPA.push({
                    nunota: nota.NUNOTA, numNota: nota.NUMNOTA, data: parseDateBR(nota.DTNEG),
                    dataHora: parseDateTimeBR(nota.HRENTSAI || nota.DTENTSAI || nota.DTNEG),
                    itens: itensNota.map(i => ({
                        codProd: i.CODPROD, nome: i.DESCRPROD,
                        qtd: Number(i.QTDNEG || 0), unid: i.CODVOL,
                        lote: i.CONTROLE?.trim() || null
                    }))
                });
            });
            eventosTransferenciaPA.sort((a, b) => sortKeyMov(a.dtKey, a.nunota, a.sequencia).localeCompare(sortKeyMov(b.dtKey, b.nunota, b.sequencia)));
            const dataPrimeiraTransfPAKey = eventosTransferenciaPA[0]?.dtKey || null;

            // ── Retornos ──
            const retornos = (retornosPorOP[op.IDIPROC] || []).map(r => ({
                nunota: r.NUNOTA, numNota: r.NUMNOTA, data: parseDateBR(r.DTNEG),
                parceiro: r.PARCEIRO, cnpj: formatCNPJ(r.CNPJ_PARCEIRO),
                codProd: r.CODPROD, nome: r.DESCRPROD, qtd: Number(r.QTDNEG || 0)
            }));

            // ── Vendas ──
            const entradasMpVinculo = codProdMpVinculo
                ? (entradasPorProd[codProdMpVinculo] || [])
                : [];
            const entradasLoteMpVinculo = loteOrigemKey
                ? entradasMpVinculo.filter(e => normalizeControle(e.CONTROLE) === loteOrigemKey)
                : entradasMpVinculo;

            const dataEntradaLoteMpKey = (() => {
                const dtVinculoOrigemKey = toDateKey(vinculoTpri?.DTNEG_ORIG);
                if (dtVinculoOrigemKey) return dtVinculoOrigemKey;

                const datas = entradasLoteMpVinculo
                    .map(e => toDateKey(e.DTNEG))
                    .filter(Boolean)
                    .sort();

                return datas[0] || null;
            })();

            const dataEntradaLoteMpDateTimeKey = dataEntradaLoteMpKey ? `${dataEntradaLoteMpKey}000000` : null;
            const dataBaseFiltroVendasDateTimeKey = [dataEntradaLoteMpDateTimeKey, dataPrimeiraTransfPAKey]
                .filter(Boolean)
                .sort()
                .slice(-1)[0] || null;
            const dataBaseFiltroVendasKey = dataBaseFiltroVendasDateTimeKey?.substring(0, 8) || null;

            const vendasDoPA = vendasPorProd[op.CODPRODPA] || [];

            const vendasFiltradasPorData = vendasDoPA.filter(v => {
                if (!dataBaseFiltroVendasDateTimeKey) return true;
                const dtVendaKey = toDateTimeKey(v.HRENTSAI) || toDateTimeKey(v.DTENTSAI) || toDateTimeKey(v.DTNEG);
                if (!dtVendaKey) return true;
                return dtVendaKey >= dataBaseFiltroVendasDateTimeKey;
            });

            const vendasBasePadrao = vendasFiltradasPorData.slice(0, 15);
            const vendasForcadas = incluirNumNotasVendaSet.size
                ? vendasDoPA.filter(v => incluirNumNotasVendaSet.has(Number(v.NUMNOTA)))
                : [];

            const vendasBaseMap = new Map();
            const pushVendaBase = (v) => {
                const key = `${v.NUNOTA}-${Number(v.SEQUENCIA || 0)}`;
                if (!vendasBaseMap.has(key)) vendasBaseMap.set(key, v);
            };

            vendasBasePadrao.forEach(pushVendaBase);
            vendasForcadas.forEach(pushVendaBase);

            const vendasBase = Array.from(vendasBaseMap.values());
            const vendasOrdenadasCrono = [...vendasBase].sort((a, b) => {
                const ka = sortKeyMov(toDateTimeKey(a.HRENTSAI) || toDateTimeKey(a.DTENTSAI) || toDateTimeKey(a.DTNEG), a.NUNOTA, a.SEQUENCIA);
                const kb = sortKeyMov(toDateTimeKey(b.HRENTSAI) || toDateTimeKey(b.DTENTSAI) || toDateTimeKey(b.DTNEG), b.NUNOTA, b.SEQUENCIA);
                return ka.localeCompare(kb);
            });

            let idxEvento = 0;
            let saldoDisponivel = 0;
            const atribuicaoPorItem = {};

            vendasOrdenadasCrono.forEach(v => {
                const dtVendaKey = toDateTimeKey(v.HRENTSAI) || toDateTimeKey(v.DTENTSAI) || toDateTimeKey(v.DTNEG) || '99999999999999';

                while (idxEvento < eventosTransferenciaPA.length) {
                    const ev = eventosTransferenciaPA[idxEvento];
                    const dtEv = ev.dtKey || '00000000000000';
                    if (dtEv <= dtVendaKey) {
                        saldoDisponivel += Number(ev.qtd || 0);
                        idxEvento += 1;
                        continue;
                    }
                    break;
                }

                const qtdVenda = Number(v.QTDNEG || 0);
                const qtdAtribuida = Math.min(qtdVenda, Math.max(saldoDisponivel, 0));
                saldoDisponivel = Math.max(saldoDisponivel - qtdAtribuida, 0);
                atribuicaoPorItem[`${v.NUNOTA}-${Number(v.SEQUENCIA || 0)}`] = qtdAtribuida;
            });

            const vendas = vendasBase.map(v => {
                const qtd = Number(v.QTDNEG || 0);
                const qtdAtribuidaProvavel = Number(atribuicaoPorItem[`${v.NUNOTA}-${Number(v.SEQUENCIA || 0)}`] || 0);
                const qtdNaoAtribuivel = Math.max(qtd - qtdAtribuidaProvavel, 0);
                const statusSIF = qtdAtribuidaProvavel <= 0
                    ? 'Não atribuível'
                    : (qtdNaoAtribuivel > 0 ? 'Atribuição parcial' : 'Atribuição integral');
                const forcadaManual = incluirNumNotasVendaSet.has(Number(v.NUMNOTA));
                return {
                    nunota: v.NUNOTA, numNota: v.NUMNOTA, data: parseDateBR(v.DTNEG),
                    dataHora: parseDateTimeBR(v.HRENTSAI || v.DTENTSAI || v.DTNEG),
                    cliente: v.CLIENTE, cnpj: formatCNPJ(v.CNPJ_CLIENTE),
                    chavenfe: v.CHAVENFE?.trim() || null,
                    qtd,
                    valor: Number(v.VLRNOTA || 0),
                    qtdAtribuidaProvavel,
                    qtdNaoAtribuivel,
                    statusSIF,
                    forcadaManual
                };
            });

            const qtdVendasListadasKg = vendas.reduce((s, v) => s + Number(v.qtd || 0), 0);
            const qtdTransferidaTOP707Kg = Number(kgTransferido || 0);
            const qtdAtribuidaProvavelKg = vendas.reduce((s, v) => s + Number(v.qtdAtribuidaProvavel || 0), 0);
            const qtdNaoAtribuivelKg = vendas.reduce((s, v) => s + Number(v.qtdNaoAtribuivel || 0), 0);
            const qtdItensVendaComControle = vendasBase.filter(v => normalizeControle(v.CONTROLE)).length;
            const qtdItensVendaSemControle = vendasBase.length - qtdItensVendaComControle;
            const qtdNotasAtribuicaoIntegral = vendas.filter(v => (v.qtdAtribuidaProvavel || 0) > 0 && (v.qtdNaoAtribuivel || 0) <= 0).length;
            const qtdNotasAtribuicaoParcial = vendas.filter(v => (v.qtdAtribuidaProvavel || 0) > 0 && (v.qtdNaoAtribuivel || 0) > 0).length;
            const qtdNotasNaoAtribuiveis = vendas.filter(v => (v.qtdAtribuidaProvavel || 0) <= 0).length;

            let grauEvidenciaCodigo = 'E4';
            let grauEvidenciaRotulo = 'E4 - Evidência indireta';
            let parecerSIF = 'Sem transferência TOP 707 nesta OP; vínculo de vendas apenas por recorte temporal.';

            if (qtdItensVendaComControle > 0) {
                grauEvidenciaCodigo = 'E1';
                grauEvidenciaRotulo = 'E1 - Evidência documental plena';
                parecerSIF = 'Existe controle/lote na nota de venda, permitindo vínculo documental direto por item.';
            } else if (qtdTransferidaTOP707Kg > 0 && qtdNaoAtribuivelKg <= 0) {
                grauEvidenciaCodigo = 'E2';
                grauEvidenciaRotulo = 'E2 - Evidência operacional forte';
                parecerSIF = 'Atribuição integral das vendas listadas dentro do saldo transferido no TOP 707.';
            } else if (qtdTransferidaTOP707Kg > 0) {
                grauEvidenciaCodigo = 'E3';
                grauEvidenciaRotulo = 'E3 - Evidência técnica cronológica';
                parecerSIF = 'Atribuição parcial por cronologia Kardex e saldo de transferência TOP 707.';
            }

            const criteriosAplicados = [
                dataEntradaLoteMpKey ? `Filtro mínimo pela entrada da MP vinculada (${formatDateKeyBR(dataEntradaLoteMpKey)})` : null,
                dataPrimeiraTransfPAKey ? `Filtro mínimo pela 1ª transferência TOP 707 (${formatDateTimeKeyBR(dataPrimeiraTransfPAKey) || formatDateKeyBR(dataPrimeiraTransfPAKey.substring(0, 8))})` : 'Sem TOP 707 para esta OP',
                'Ordenação cronológica por data/hora de movimentação (HRENTSAI; fallback DTENTSAI/DTNEG)',
                'Alocação sequencial por saldo transferido no TOP 707'
            ].filter(Boolean);

            const limitacoes = [
                qtdItensVendaSemControle > 0 ? 'Itens de venda sem controle/lote no documento fiscal' : null,
                qtdNaoAtribuivelKg > 0 ? `Saldo não atribuível no recorte: ${qtdNaoAtribuivelKg.toFixed(3)} KG` : null
            ].filter(Boolean);

            const recomendacoes = [
                'Manter este relatório como memória de cálculo auditável para rastreio SIF',
                'Para prova plena futura, registrar lote na expedição (etiqueta/coletor/integrador) vinculado ao item da venda',
                'Para estoque físico atual, consolidar inventário por etiqueta/lote com data/hora e responsável'
            ];

            const auditoriaSIF = {
                grauEvidenciaCodigo,
                grauEvidenciaRotulo,
                parecerSIF,
                criteriosAplicados,
                limitacoes,
                recomendacoes,
                qtdNotasAtribuicaoIntegral,
                qtdNotasAtribuicaoParcial,
                qtdNotasNaoAtribuiveis,
                qtdItensVendaComControle,
                qtdItensVendaSemControle
            };

            const vendasResumo = {
                dataEntradaLoteMp: formatDateKeyBR(dataEntradaLoteMpKey),
                dataPrimeiraTransferenciaPA: formatDateTimeKeyBR(dataPrimeiraTransfPAKey) || formatDateKeyBR(dataPrimeiraTransfPAKey?.substring(0, 8)),
                dataBaseFiltro: formatDateTimeKeyBR(dataBaseFiltroVendasDateTimeKey) || formatDateKeyBR(dataBaseFiltroVendasKey),
                qtdVendasListadasKg,
                qtdTransferidaTOP707Kg,
                qtdAtribuidaProvavelKg,
                qtdNaoAtribuivelKg,
                possuiTransferenciaPA: qtdTransferidaTOP707Kg > 0,
                auditoriaSIF
            };

            // ── Rendimento ──
            const totalKgMPTransf = Object.values(mpsConsumidas).reduce((s, mp) => s + mp.qtdTotal, 0);
            const rendProcesso = kgMPConsumida > 0 ? ((kgPAProduzida / kgMPConsumida) * 100) : 0;
            const progresso = totalKgMPTransf > 0 ? ((kgMPConsumida / totalKgMPTransf) * 100) : 0;

            const qtdPlan = Number(op.QTDPRODUZIR || 0);

            // ── Estoque atual dos produtos desta OP ──
            const modoVinculoEstrito = Boolean(codProdMpVinculo);
            const prodsNestaOP = modoVinculoEstrito
                ? new Set([codPA, codProdMpVinculo])
                : new Set([codPA, ...Object.keys(mpsConsumidas).map(Number)]);
            const lotePAKey = normalizeControle(op.LOTE_PA);

            const locaisPALote = lotePAKey
                ? (estoquePorProdLote[codPA]?.[lotePAKey] || {})
                : {};
            const enderecosPALote = lotePAKey
                ? (enderecosPorProdLote[codPA]?.[lotePAKey] || [])
                : [];

            const estoqueAtual = [...prodsNestaOP].map(cod => {
                const det = prodDetalhe[cod] || {};
                let locais = {};
                let enderecos = [];
                let origemEstoque = null;
                let filtro = null;

                if (cod === codPA) {
                    if (modoVinculoEstrito) {
                        locais = locaisPALote;
                        enderecos = enderecosPALote;
                        origemEstoque = 'PA_LOTE_OP';
                        filtro = lotePAKey
                            ? `PA por lote da OP (${op.LOTE_PA})`
                            : 'PA por lote da OP';
                    } else {
                        const temSaldoPALote = Object.values(locaisPALote).some(l => Number(l.estoque || 0) > 0);
                        if (temSaldoPALote || enderecosPALote.length > 0) {
                            locais = locaisPALote;
                            enderecos = enderecosPALote;
                            origemEstoque = 'PA_LOTE_OP';
                            filtro = lotePAKey
                                ? `PA por lote da OP (${op.LOTE_PA})`
                                : 'PA por lote da OP';
                        } else {
                            locais = estoquePorProd[cod] || {};
                            enderecos = enderecosPorProd[cod] || [];
                            origemEstoque = 'PA_GERAL';
                            filtro = 'PA geral (sem filtro de lote)';
                        }
                    }
                } else {
                    locais = loteOrigemKey
                        ? (estoquePorProdLote[cod]?.[loteOrigemKey] || {})
                        : (estoquePorProd[cod] || {});
                    enderecos = loteOrigemKey
                        ? (enderecosPorProdLote[cod]?.[loteOrigemKey] || [])
                        : (enderecosPorProd[cod] || []);
                    origemEstoque = loteOrigemKey ? 'MP_VINCULO_LOTE_FORNECEDOR' : 'MP_GERAL';
                    filtro = loteOrigemKey
                        ? `MP vinculada ao lote fornecedor (${loteOrigem})`
                        : 'MP sem filtro de lote fornecedor';
                }

                return {
                    codProd: cod,
                    nome: det.DESCRPROD || String(cod),
                    tipo: cod === codPA ? 'PA' : 'MP',
                    origemEstoque,
                    filtro,
                    locais: [101, 102, 103, 104]
                        .map(l => locais[l] || { codLocal: l, descrLocal: localNomes[l], estoque: 0, reservado: 0, bloqueado: false })
                        .filter(l => l.estoque > 0 || (cod === codPA && l.codLocal === 103)),
                    enderecos
                };
            });

            const temSaldoPALote = Object.values(locaisPALote).some(l => Number(l.estoque || 0) > 0) || enderecosPALote.length > 0;
            const estoquePAGeral = modoVinculoEstrito && !temSaldoPALote
                ? [{
                    codProd: codPA,
                    nome: detPA.DESCRPROD || op.NOME_PA || String(codPA),
                    tipo: 'PA',
                    origemEstoque: 'PA_GERAL_SEM_VINCULO',
                    filtro: 'PA geral (ERP sem controle de lote para separar por vínculo)',
                    locais: [101, 102, 103, 104]
                        .map(l => (estoquePorProd[codPA] || {})[l] || { codLocal: l, descrLocal: localNomes[l], estoque: 0, reservado: 0, bloqueado: false })
                        .filter(l => l.estoque > 0 || l.codLocal === 103),
                    enderecos: enderecosPorProd[codPA] || []
                }]
                : [];

            return {
                op: {
                    id: op.IDIPROC, lote: op.LOTE_PA || 'SEM LOTE',
                    status: statusMap[op.STATUSPROC] || op.STATUSPROC,
                    processo: op.PROCESSO || null, codPrc: op.CODPRC || null,
                    dataInicio: parseDateBR(op.DHINST), dataTermino: parseDateBR(op.DHTERMINO),
                    pesoPlanejado: qtdPlan, kgProduzido: kgPAProduzida, kgTransferido,
                    aproveitamento: qtdPlan > 0 ? ((kgPAProduzida / qtdPlan) * 100).toFixed(1) + '%' : 'N/A',
                    notaOrigem,
                    nunotaOrigem,
                    loteOrigem,
                    dataEntradaLoteMp: formatDateKeyBR(dataEntradaLoteMpKey),
                    dataPrimeiraTransferenciaPA: formatDateTimeKeyBR(dataPrimeiraTransfPAKey) || formatDateKeyBR(dataPrimeiraTransfPAKey?.substring(0, 8)),
                    dataBaseFiltroVendas: formatDateTimeKeyBR(dataBaseFiltroVendasDateTimeKey) || formatDateKeyBR(dataBaseFiltroVendasKey),
                    codProdMpVinculo,
                    origemVinculo,
                    obsVinculo
                },
                produtoAcabado: {
                    codigo: op.CODPRODPA, nome: op.NOME_PA, lote: op.LOTE_PA,
                    fabricacao: parseDateBR(op.DTFAB), validade: parseDateBR(op.DTVAL),
                    concluido: op.CONCLUIDO === 'S',
                    ncm: detPA.NCM || null,
                    marca: detPA.MARCA || null,
                    ean: detPA.CODBARDIFGTIN || null,
                    shelfLife: detPA.SHELFLIFE || null,
                    shelfLifeMin: detPA.SHELFLIFEMIN || null,
                    pesoBruto: detPA.PESOBRUTO || null,
                    pesoLiq: detPA.PESOLIQ || null,
                    refInterna: detPA.AD_CODREF || null
                },
                materiaPrima: Object.values(mpsConsumidas),
                insumosProducao: Object.values(insumosMap),
                etapasProducao: etapas,
                apontamentos,
                rendimento: {
                    kgMPTransferida: totalKgMPTransf,
                    kgMPConsumida,
                    kgPAProduzida,
                    rendimentoProcesso: rendProcesso.toFixed(1),
                    progressoMP: progresso.toFixed(1),
                    perdaKg: kgMPConsumida > kgPAProduzida ? (kgMPConsumida - kgPAProduzida) : 0
                },
                transferenciasPA,
                retornos,
                vendas,
                vendasResumo,
                auditoriaSIF,
                estoqueAtual,
                estoquePAGeral,
                resumo: {
                    totalMPs: Object.keys(mpsConsumidas).length,
                    totalKgMP: totalKgMPTransf,
                    totalKgMPConsumidaVinculo: qtdConsumidaMPVinculoNestaOP,
                    totalKgProduzido: kgPAProduzida,
                    totalKgTransferido: kgTransferido,
                    totalInsumos: Object.keys(insumosMap).length,
                    totalEtapas: etapas.length,
                    totalRetornos: retornos.length,
                    totalVendas: vendas.length,
                    rendimento: rendProcesso.toFixed(1) + '%'
                }
            };
        });

        // ── Saldo teórico do vínculo de MP (memória de cálculo no recorte atual) ──
        const gruposSaldoTeorico = {};
        const toNum = v => Number(v || 0);

        resultado.forEach(item => {
            const codMP = Number(item.op?.codProdMpVinculo || 0);
            const notaOrigem = item.op?.notaOrigem ?? null;
            const loteOrigemVinc = item.op?.loteOrigem ? String(item.op.loteOrigem).trim() : null;

            if (!codMP || !notaOrigem) return;

            const chave = `${codMP}|${notaOrigem}|${loteOrigemVinc || ''}`;
            if (!gruposSaldoTeorico[chave]) {
                gruposSaldoTeorico[chave] = {
                    chave,
                    codProdMP: codMP,
                    notaOrigem,
                    loteOrigem: loteOrigemVinc,
                    qtdEntradaOrigemKg: 0,
                    qtdConsumidaAcumuladaKg: 0,
                    ops: new Set()
                };
            }

            const grupo = gruposSaldoTeorico[chave];
            grupo.ops.add(item.op.id);

            const mpVinculada = (item.materiaPrima || []).find(mp => Number(mp.codProd) === codMP);
            const qtdEntradaOrigem = toNum(mpVinculada?.origem?.qtdEntrada);
            if (qtdEntradaOrigem > grupo.qtdEntradaOrigemKg) {
                grupo.qtdEntradaOrigemKg = qtdEntradaOrigem;
            }

            grupo.qtdConsumidaAcumuladaKg += toNum(item.resumo?.totalKgMPConsumidaVinculo);
        });

        resultado.forEach(item => {
            const codMP = Number(item.op?.codProdMpVinculo || 0);
            const notaOrigem = item.op?.notaOrigem ?? null;
            const loteOrigemVinc = item.op?.loteOrigem ? String(item.op.loteOrigem).trim() : null;

            if (!codMP || !notaOrigem) return;

            const chave = `${codMP}|${notaOrigem}|${loteOrigemVinc || ''}`;
            const grupo = gruposSaldoTeorico[chave];
            if (!grupo) return;

            const saldoTeoricoKg = Number((grupo.qtdEntradaOrigemKg - grupo.qtdConsumidaAcumuladaKg).toFixed(3));
            const statusSaldo = saldoTeoricoKg > 0
                ? 'Saldo teórico positivo'
                : (saldoTeoricoKg < 0 ? 'Consumo acima da entrada no recorte' : 'Saldo teórico zerado');

            item.saldoTeoricoVinculo = {
                codProdMP: grupo.codProdMP,
                notaOrigem: grupo.notaOrigem,
                loteOrigem: grupo.loteOrigem,
                qtdEntradaOrigemKg: Number(grupo.qtdEntradaOrigemKg.toFixed(3)),
                qtdConsumidaAcumuladaKg: Number(grupo.qtdConsumidaAcumuladaKg.toFixed(3)),
                qtdConsumidaNestaOPKg: Number(toNum(item.resumo?.totalKgMPConsumidaVinculo).toFixed(3)),
                saldoTeoricoKg,
                status: statusSaldo,
                escopoCalculo: 'Recorte atual do relatório',
                qtdOpsVinculadasNoRecorte: grupo.ops.size
            };
        });

        console.log(`[SIF] ${resultado.length} OPs processadas OK`);
        return resultado;
    } catch (err) {
        console.error('TRACE SIF FATAL:', err.message);
        throw err;
    }
}
