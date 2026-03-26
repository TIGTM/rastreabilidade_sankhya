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

async function buscarOPs(d1, d2, codProd, lote, codPrc) {
    let where = `P.DHINST >= '${d1}' AND P.DHINST < '${nextDay(d2)}'`;
    if (codProd) where += ` AND PA.CODPRODPA = ${Number(codProd)}`;
    if (lote) where += ` AND PA.NROLOTE LIKE '%${String(lote).replace(/'/g, '')}%'`;
    if (codPrc) where += ` AND PC.CODPRC = ${Number(codPrc)}`;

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
        SELECT C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.DTNEG, C.CODTIPOPER, C.CODPARC,
               C.VLRNOTA, C.STATUSNOTA, C.IDIPROC, C.CODEMP, C.CHAVENFE, C.OBSERVACAO,
               ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO,
               PAR.CGC_CPF AS CNPJ_PARCEIRO
        FROM TGFCAB C
        LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
        WHERE C.IDIPROC IN (${idiprocs.join(',')})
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
                   E.ESTOQUE, E.RESERVADO, E.WMSBLOQUEADO
            FROM TGFEST E
            JOIN TGFLOC L ON L.CODLOCAL = E.CODLOCAL
            JOIN TGFPRO P ON P.CODPROD = E.CODPROD
            WHERE E.CODPROD IN (${codProds.join(',')})
            AND E.CODLOCAL IN (101, 102, 103, 104)
            AND E.CODEMP = 2
            ORDER BY E.CODPROD, E.CODLOCAL
        `),
        executarSQL(`
            SELECT W.CODPROD, P.DESCRPROD,
                   EN.CODEND, EN.ENDERECO, EN.DESCREND,
                   W.ESTOQUE, W.DTVAL
            FROM TGWEST W
            JOIN TGWEND EN ON EN.CODEND = W.CODEND
            JOIN TGFPRO P ON P.CODPROD = W.CODPROD
            WHERE W.CODPROD IN (${codProds.join(',')})
            AND W.ESTOQUE > 0
            AND W.CODEMP = 2
            ORDER BY W.CODPROD, EN.ENDERECO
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
                   C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.DTNEG, C.CODTIPOPER, C.CODPARC,
                   C.VLRNOTA, C.CHAVENFE,
                   ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS CLIENTE,
                   PAR.CGC_CPF AS CNPJ_CLIENTE,
                   I.CODPROD, PR.DESCRPROD, I.QTDNEG, I.CODVOL, I.CONTROLE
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

export async function gerarDadosRastreabilidade(dtInicio, dtFim, codProd = null, lote = null, codPrc = null) {
    const d1 = toStrict8(dtInicio) || '20260301';
    const d2 = toStrict8(dtFim) || '20260331';

    console.log(`[SIF] Período: ${d1}→${d2} | Produto: ${codProd || 'todos'} | Lote: ${lote || 'todos'} | Processo: ${codPrc || 'todos'}`);

    try {
        // 1. OPs
        const ops = await buscarOPs(d1, d2, codProd, lote, codPrc);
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

        // Indexar estoque: { [codProd]: { [codLocal]: { ... } } }
        const estoquePorProd = {};
        const localNomes = { 101: 'Matéria-Prima', 102: 'Em Processo', 103: 'Produto Acabado', 104: 'Produto Processado' };
        estoqueRows.locaisRows.forEach(e => {
            if (!estoquePorProd[e.CODPROD]) estoquePorProd[e.CODPROD] = {};
            estoquePorProd[e.CODPROD][e.CODLOCAL] = {
                codLocal: e.CODLOCAL,
                descrLocal: localNomes[e.CODLOCAL] || e.DESCRLOCAL?.trim(),
                estoque: Number(e.ESTOQUE || 0),
                reservado: Number(e.RESERVADO || 0),
                bloqueado: e.WMSBLOQUEADO === 'S'
            };
        });

        // Indexar endereços WMS: { [codProd]: [ { endereco, descrend, estoque, dtval } ] }
        const enderecosPorProd = {};
        estoqueRows.enderecosRows.forEach(e => {
            if (!enderecosPorProd[e.CODPROD]) enderecosPorProd[e.CODPROD] = [];
            enderecosPorProd[e.CODPROD].push({
                codEnd: e.CODEND,
                endereco: e.ENDERECO?.trim(),
                descrEnd: e.DESCREND?.trim(),
                estoque: Number(e.ESTOQUE || 0),
                dtVal: parseDateBR(e.DTVAL)
            });
        });

        // ─── 6. Montar resultado ────────────────────────────────────────

        const statusMap = { 'A': 'Em Andamento', 'F': 'Finalizada', 'C': 'Cancelada', 'P': 'Planejada', 'I': 'Iniciada' };

        const resultado = ops.map(op => {
            const g = notasPorOP[op.IDIPROC] || { transferenciasMP: [], apontamentos: [], transferenciasPA: [], retornos: [], outros: [] };
            const codPA = Number(op.CODPRODPA);
            const detPA = prodDetalhe[codPA] || {};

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
            const dataOP = op.DHINST?.replace(/\s.*/, '') || d2;
            Object.values(mpsConsumidas).forEach(mp => {
                const entradas = entradasPorProd[mp.codProd] || [];
                const match = entradas.find(e => (e.DTNEG || '').replace(/\s.*/, '') <= dataOP + '99') || entradas[0];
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

            // ── Transferências PA (TOP 707) ──
            let kgTransferido = 0;
            const transferenciasPA = [];
            g.transferenciasPA.forEach(nota => {
                const itensNota = itensPorNota[nota.NUNOTA] || [];
                itensNota.forEach(item => { kgTransferido += Number(item.QTDNEG || 0); });
                transferenciasPA.push({
                    nunota: nota.NUNOTA, numNota: nota.NUMNOTA, data: parseDateBR(nota.DTNEG),
                    itens: itensNota.map(i => ({
                        codProd: i.CODPROD, nome: i.DESCRPROD,
                        qtd: Number(i.QTDNEG || 0), unid: i.CODVOL,
                        lote: i.CONTROLE?.trim() || null
                    }))
                });
            });

            // ── Retornos ──
            const retornos = (retornosPorOP[op.IDIPROC] || []).map(r => ({
                nunota: r.NUNOTA, numNota: r.NUMNOTA, data: parseDateBR(r.DTNEG),
                parceiro: r.PARCEIRO, cnpj: formatCNPJ(r.CNPJ_PARCEIRO),
                codProd: r.CODPROD, nome: r.DESCRPROD, qtd: Number(r.QTDNEG || 0)
            }));

            // ── Vendas ──
            const vendas = (vendasPorProd[op.CODPRODPA] || []).slice(0, 15).map(v => ({
                nunota: v.NUNOTA, numNota: v.NUMNOTA, data: parseDateBR(v.DTNEG),
                cliente: v.CLIENTE, cnpj: formatCNPJ(v.CNPJ_CLIENTE),
                chavenfe: v.CHAVENFE?.trim() || null,
                qtd: Number(v.QTDNEG || 0), valor: Number(v.VLRNOTA || 0)
            }));

            // ── Rendimento ──
            const totalKgMPTransf = Object.values(mpsConsumidas).reduce((s, mp) => s + mp.qtdTotal, 0);
            const rendProcesso = kgMPConsumida > 0 ? ((kgPAProduzida / kgMPConsumida) * 100) : 0;
            const progresso = totalKgMPTransf > 0 ? ((kgMPConsumida / totalKgMPTransf) * 100) : 0;

            const qtdPlan = Number(op.QTDPRODUZIR || 0);

            // ── Estoque atual dos produtos desta OP ──
            const prodsNestaOP = new Set([codPA, ...Object.keys(mpsConsumidas).map(Number)]);
            const estoqueAtual = [...prodsNestaOP].map(cod => {
                const det = prodDetalhe[cod] || {};
                const locais = estoquePorProd[cod] || {};
                return {
                    codProd: cod,
                    nome: det.DESCRPROD || String(cod),
                    tipo: cod === codPA ? 'PA' : 'MP',
                    locais: [101, 102, 103, 104]
                        .map(l => locais[l] || { codLocal: l, descrLocal: localNomes[l], estoque: 0, reservado: 0, bloqueado: false })
                        .filter(l => l.estoque > 0 || (cod === codPA && l.codLocal === 103)),
                    enderecos: enderecosPorProd[cod] || []
                };
            });

            return {
                op: {
                    id: op.IDIPROC, lote: op.LOTE_PA || 'SEM LOTE',
                    status: statusMap[op.STATUSPROC] || op.STATUSPROC,
                    processo: op.PROCESSO || null, codPrc: op.CODPRC || null,
                    dataInicio: parseDateBR(op.DHINST), dataTermino: parseDateBR(op.DHTERMINO),
                    pesoPlanejado: qtdPlan, kgProduzido: kgPAProduzida, kgTransferido,
                    aproveitamento: qtdPlan > 0 ? ((kgPAProduzida / qtdPlan) * 100).toFixed(1) + '%' : 'N/A'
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
                estoqueAtual,
                resumo: {
                    totalMPs: Object.keys(mpsConsumidas).length,
                    totalKgMP: totalKgMPTransf,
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

        console.log(`[SIF] ${resultado.length} OPs processadas OK`);
        return resultado;
    } catch (err) {
        console.error('TRACE SIF FATAL:', err.message);
        throw err;
    }
}
