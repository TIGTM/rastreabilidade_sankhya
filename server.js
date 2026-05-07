/**
 * GTM Backend Cloud — Servidor Express
 *
 * Este backend é independente do projeto de rastreabilidade local.
 * Serve como ponte entre o template HTML (dentro do Sankhya ERP)
 * e a API do Sankhya via OAuth 2.0.
 *
 * Deploy: Railway, Render, Fly.io, servidor próprio com PM2, etc.
 *
 * Rotas (idênticas ao projeto original):
 *   GET  /health              → Health check
 *   GET  /api/processos       → Lista processos produtivos (dropdown)
 *   GET  /api/rastreabilidade → Relatório completo de rastreabilidade
 */
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { executarSQL, salvarRegistro } from './sankhya-api.js';
import { gerarDadosRastreabilidade } from './trace-report.js';

const app  = express();
const port = process.env.PORT || 3000;

// ─── Middlewares ──────────────────────────────────────────────────────────────
app.use(cors());
app.use(express.json());

app.use((req, _res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    next();
});

// ─── Health Check ────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── GET /api/processos ──────────────────────────────────────────────────────
// Lista processos produtivos para o dropdown do filtro.
app.get('/api/processos', async (req, res) => {
    try {
        const r = await executarSQL(`
            SELECT PC.CODPRC, PC.DESCRABREV
            FROM TPRPRC PC
            WHERE PC.ATIVO = 'S'
            GROUP BY PC.CODPRC, PC.DESCRABREV
            ORDER BY PC.CODPRC
        `);
        res.json(r.registros || []);
    } catch (error) {
        console.error('[processos] ERRO:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ─── GET /api/rastreabilidade ────────────────────────────────────────────────
// Relatório completo de rastreabilidade — mesma lógica do projeto original.
app.get('/api/rastreabilidade', async (req, res) => {
    try {
        console.log(`[ROUTE] /api/rastreabilidade - Query:`, JSON.stringify(req.query));
        const { inicio, fim, codProd, lote, codPrc, codProdMP, idiprocs: idiprocsParam, incluirNumNotasVenda } = req.query;

        const dtInicio = (inicio && inicio !== 'undefined') ? inicio : '20260301';
        const dtFim    = (fim && fim !== 'undefined') ? fim : '20260331';

        // idiprocs=976,986 → busca OPs específicas, ignorando filtros de data
        const idiprocsFixos = idiprocsParam
            ? String(idiprocsParam).split(',').map(Number).filter(Boolean)
            : null;

        const incluirNumNotasVendaList = incluirNumNotasVenda
            ? [...new Set(String(incluirNumNotasVenda)
                .split(',')
                .map(v => Number(String(v).trim()))
                .filter(n => Number.isInteger(n) && n > 0))]
            : [];

        console.log(`[DEBUG] Params: i=${dtInicio}, f=${dtFim}, p=${codProd}, l=${lote}, proc=${codPrc}, mp=${codProdMP}, idiprocs=${idiprocsFixos?.join(',') || 'não'}, incluirNumNotasVenda=${incluirNumNotasVendaList.join(',') || 'não'}`);
        const dados = await gerarDadosRastreabilidade(dtInicio, dtFim, codProd, lote, codPrc, codProdMP, idiprocsFixos, incluirNumNotasVendaList);
        res.json(dados);
    } catch (error) {
        console.error('[rastreabilidade] ERRO:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ─── GET /api/consumo-mp ─────────────────────────────────────────────────────
// Retorna consumo de matéria-prima por período e código(s) de produto.
// Query params: inicio (YYYYMMDD), fim (YYYYMMDD), codprods (ex: "391,392")
app.get('/api/consumo-mp', async (req, res) => {
    try {
        const { inicio, fim, codprods } = req.query;

        if (!inicio || !fim) {
            return res.status(400).json({ error: 'Parâmetros obrigatórios: inicio, fim' });
        }
        if (!codprods) {
            return res.status(400).json({ error: 'Parâmetro obrigatório: codprods (ex: 391 ou 391,392,393)' });
        }

        // Valida que todos os valores são inteiros (evita SQL injection)
        const codList = codprods.split(',').map(s => s.trim());
        if (codList.some(c => !/^\d+$/.test(c))) {
            return res.status(400).json({ error: 'codprods deve conter apenas números inteiros separados por vírgula' });
        }

        const dtIni = String(inicio).replace(/\D/g, '');
        const dtFim = String(fim).replace(/\D/g, '');
        if (!/^\d{8}$/.test(dtIni) || !/^\d{8}$/.test(dtFim)) {
            return res.status(400).json({ error: 'Datas devem estar no formato YYYYMMDD' });
        }

        const sql = `
            SELECT
                C.IDIPROC                   AS NRO_OP,
                PR2.NROLOTE                 AS LOTE_OP,
                I.CODPROD                   AS COD_MP,
                PRmp.DESCRPROD              AS MATERIA_PRIMA,
                MIN(C.DTNEG)                AS PRIMEIRA_BAIXA,
                MAX(C.DTNEG)                AS ULTIMA_BAIXA,
                COUNT(DISTINCT C.NUNOTA)    AS APONTAMENTOS,
                SUM(I.QTDNEG)               AS TOTAL_KG
            FROM TGFCAB C
            INNER JOIN TGFITE I      ON I.NUNOTA     = C.NUNOTA
            INNER JOIN TGFPRO PRmp   ON PRmp.CODPROD = I.CODPROD
            LEFT  JOIN TPRIPROC PR2  ON PR2.IDIPROC  = C.IDIPROC
            WHERE C.DTNEG BETWEEN '${dtIni}' AND '${dtFim}'
            AND I.CODPROD IN (${codList.join(',')})
            AND C.CODTIPOPER IN (704, 705, 706)
            GROUP BY C.IDIPROC, PR2.NROLOTE, I.CODPROD, PRmp.DESCRPROD
            ORDER BY I.CODPROD, C.IDIPROC
        `;

        const r = await executarSQL(sql);
        res.json(r.registros || []);
    } catch (error) {
        console.error('[consumo-mp] ERRO:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ─── GET /api/nunota ─────────────────────────────────────────────────────────
// Retorna cabeçalho(s) de NF por NUNOTA (chave interna). Aceita lista: ?nunota=1,2,3
app.get('/api/nunota', async (req, res) => {
    try {
        const { nunota } = req.query;
        if (!nunota) return res.status(400).json({ error: 'Informe ?nunota=XXXX' });
        const ids = String(nunota).split(',').map(Number).filter(Boolean);
        if (!ids.length) return res.status(400).json({ error: 'NUNOTA inválida' });
        const r = await executarSQL(`
            SELECT C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.STATUSNOTA, C.DTNEG,
                   C.VLRNOTA, C.CODTIPOPER, C.IDIPROC, C.NUMPEDIDO,
                   ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO,
                   PAR.CGC_CPF AS CNPJ
            FROM TGFCAB C
            LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
            WHERE C.NUNOTA IN (${ids.join(',')})
            ORDER BY C.NUNOTA
        `);
        res.json(r.registros || []);
    } catch (e) {
        console.error('[nunota] ERRO:', e.message);
        res.status(500).json({ error: e.message });
    }
});

// ─── POST /api/tprinota ────────────────────────────────────────────────────
// Vincula uma NF (NUNOTA) a uma OP (IDIPROC) na tabela TPRINOTA.
// Body: { idiproc: number, nunota: number, seqnota?: number }
app.post('/api/tprinota', async (req, res) => {
    try {
        const { idiproc, nunota, seqnota = 1 } = req.body;
        if (!idiproc || !nunota) return res.status(400).json({ error: 'Informe idiproc e nunota no body' });

        // Verificar se já existe
        const existe = await executarSQL(`SELECT * FROM TPRINOTA WHERE IDIPROC = ${Number(idiproc)} AND NUNOTA = ${Number(nunota)}`);
        if ((existe.registros || []).length > 0) {
            return res.json({ ok: true, msg: 'Vínculo já existe', registro: existe.registros[0] });
        }

        // Tentar via CRUDServiceProvider.saveRecord — nome encontrado no Dicionário de Dados
        const entidades = ['InstanciaItemNota', 'InstancialItemNota', 'OrdemProducaoNota', 'NfOrdemProducao'];
        let sucesso = null;
        const erros = [];
        for (const ent of entidades) {
            try {
                const r = await salvarRegistro(ent, { IDIPROC: idiproc, NUNOTA: nunota, SEQNOTA: seqnota });
                sucesso = { entidade: ent, resposta: r };
                break;
            } catch (e) {
                erros.push({ entidade: ent, erro: e.message });
            }
        }

        if (sucesso) {
            // Verificar se gravou
            const conf = await executarSQL(`SELECT * FROM TPRINOTA WHERE IDIPROC = ${Number(idiproc)} AND NUNOTA = ${Number(nunota)}`);
            return res.json({ ok: true, entidade: sucesso.entidade, registros: conf.registros });
        }

        res.status(500).json({ ok: false, erros });
    } catch (e) {
        console.error('[tprinota] ERRO:', e.message);
        res.status(500).json({ error: e.message });
    }
});

// ─── GET /api/busca-nf ───────────────────────────────────────────────────────
// Busca TODOS os registros com um dado NUMNOTA (pode haver múltiplos NUNOTAs).
// Retorna: cabecalho[], itens[], vinculosNF[], opsVinculadas[], opsConsumoMP[]
app.get('/api/busca-nf', async (req, res) => {
    try {
        const { numnota } = req.query;
        if (!numnota) return res.status(400).json({ error: 'Informe ?numnota=XXXX' });
        const num = Number(numnota);
        if (!Number.isInteger(num) || num <= 0) return res.status(400).json({ error: 'numnota deve ser um inteiro positivo' });

        // 1. Cabeçalhos — todos os NUNOTAs com esse número
        const cab = await executarSQL(`
            SELECT C.NUNOTA, C.NUMNOTA, C.TIPMOV, C.STATUSNOTA, C.DTNEG,
                   C.CODPARC, C.VLRNOTA, C.IDIPROC, C.NUMPEDIDO, C.CODTIPOPER,
                   ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO,
                   PAR.CGC_CPF AS CNPJ
            FROM TGFCAB C
            LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C.CODPARC
            WHERE C.NUMNOTA = ${num}
            ORDER BY C.DTNEG DESC
        `);

        const nunotas = (cab.registros || []).map(r => r.NUNOTA);

        // 2. Itens de todos os NUNOTAs
        const itens = nunotas.length ? await executarSQL(`
            SELECT I.NUNOTA, I.CODPROD, PR.DESCRPROD, I.QTDNEG, I.VLRUNIT,
                   I.VLRTOT, I.CONTROLE AS NROLOTE, I.CODVOL
            FROM TGFITE I
            JOIN TGFPRO PR ON PR.CODPROD = I.CODPROD
            WHERE I.NUNOTA IN (${nunotas.join(',')})
            ORDER BY I.NUNOTA, I.CODPROD
        `) : { registros: [] };

        // 3. Vínculos TGFVAR
        const vinculos = nunotas.length ? await executarSQL(`
            SELECT V.NUNOTA, V.NUNOTAORIG,
                   C1.NUMNOTA AS NOTA_DEST, C1.TIPMOV AS TIPO_DEST,
                   C2.NUMNOTA AS NOTA_ORIG, C2.TIPMOV AS TIPO_ORIG, C2.DTNEG AS DT_ORIG,
                   ISNULL(NULLIF(PAR.NOMEPARC,''), PAR.RAZAOSOCIAL) AS PARCEIRO_ORIG
            FROM TGFVAR V
            JOIN TGFCAB C1 ON C1.NUNOTA = V.NUNOTA
            JOIN TGFCAB C2 ON C2.NUNOTA = V.NUNOTAORIG
            LEFT JOIN TGFPAR PAR ON PAR.CODPARC = C2.CODPARC
            WHERE V.NUNOTA IN (${nunotas.join(',')}) OR V.NUNOTAORIG IN (${nunotas.join(',')})
        `) : { registros: [] };

        // 4. OPs vinculadas via IDIPROC
        const idiprocList = (cab.registros || []).map(r => r.IDIPROC).filter(Boolean);
        const ops = idiprocList.length ? await executarSQL(`
            SELECT P.IDIPROC, P.NROLOTE, P.STATUSPROC, P.DHINST, P.DHTERMINO,
                   PA.CODPRODPA, PR.DESCRPROD AS NOME_PA, PA.NROLOTE AS LOTE_PA, PA.QTDPRODUZIR
            FROM TPRIPROC P
            JOIN TPRIPA PA ON PA.IDIPROC = P.IDIPROC
            JOIN TGFPRO PR ON PR.CODPROD = PA.CODPRODPA
            WHERE P.IDIPROC IN (${idiprocList.join(',')})
        `) : { registros: [] };

        // 5. OPs que consumiram esta NF como MP (via vínculos TGFVAR → TOP 704/705/706)
        const nunotasDestino = (vinculos.registros || [])
            .filter(v => nunotas.includes(v.NUNOTAORIG))
            .map(v => v.NUNOTA);
        const uniqueDest = [...new Set(nunotasDestino)];
        const opsConsumo = uniqueDest.length ? await executarSQL(`
            SELECT DISTINCT P.IDIPROC, P.NROLOTE, P.STATUSPROC, P.DHINST,
                   PA.CODPRODPA, PR.DESCRPROD AS NOME_PA, PA.NROLOTE AS LOTE_PA,
                   PA.QTDPRODUZIR, C.NUMNOTA AS NF_CONSUMO, C.CODTIPOPER AS TOP_CONSUMO
            FROM TGFCAB C
            JOIN TPRIPROC P ON P.IDIPROC = C.IDIPROC
            JOIN TPRIPA PA ON PA.IDIPROC = P.IDIPROC
            JOIN TGFPRO PR ON PR.CODPROD = PA.CODPRODPA
            WHERE C.NUNOTA IN (${uniqueDest.join(',')})
            AND C.CODTIPOPER IN (704, 705, 706)
            ORDER BY P.DHINST DESC
        `) : { registros: [] };

        // 6. OPs via correspondência de quantidade (para NFs de compra sem vínculo TGFVAR)
        // Lógica: para cada item de NF de entrada (TIPMOV=C/E), busca NF de transferência TOP 704
        // criada em até 7 dias, com o mesmo CODPROD e quantidade dentro de 0.1% de tolerância.
        // Isso identifica com precisão qual OP recebeu aquela compra específica.
        const comprasNunotas = (cab.registros || [])
            .filter(c => c.TIPMOV === 'C' || c.TIPMOV === 'E')
            .map(c => c.NUNOTA);
        const itensCompra = (itens.registros || []).filter(i => comprasNunotas.includes(i.NUNOTA));

        let idiprocsQty = [];
        for (const item of itensCompra) {
            if (!item.QTDNEG || item.QTDNEG <= 0) continue;
            // Parse DTNEG da NF de compra: "DDMMYYYY HH:MM:SS" → "YYYYMMDD"
            const cabItem = (cab.registros || []).find(c => c.NUNOTA === item.NUNOTA);
            if (!cabItem) continue;
            const raw = String(cabItem.DTNEG || '').replace(/\D/g, '').substring(0, 8);
            if (raw.length < 8) continue;
            const sqlDt = `${raw.slice(4,8)}${raw.slice(2,4)}${raw.slice(0,2)}`;  // YYYYMMDD
            const y = parseInt(sqlDt.slice(0,4)), m = parseInt(sqlDt.slice(4,6)), d = parseInt(sqlDt.slice(6,8));
            const dtFimTransf = new Date(y, m-1, d+7);
            const sqlDtFim = `${dtFimTransf.getFullYear()}${String(dtFimTransf.getMonth()+1).padStart(2,'0')}${String(dtFimTransf.getDate()).padStart(2,'0')}`;

            const tol = item.QTDNEG * 0.001; // 0.1% tolerância
            const rQty = await executarSQL(`
                SELECT DISTINCT C.IDIPROC
                FROM TGFCAB C
                JOIN TGFITE I ON I.NUNOTA = C.NUNOTA AND I.CODPROD = ${Number(item.CODPROD)}
                WHERE C.CODTIPOPER IN (704, 705, 706)
                AND C.DTNEG >= '${sqlDt}' AND C.DTNEG < '${sqlDtFim}'
                AND ABS(I.QTDNEG - ${item.QTDNEG}) <= ${tol}
                AND C.IDIPROC IS NOT NULL
            `);
            idiprocsQty.push(...(rQty.registros || []).map(r => r.IDIPROC));
        }
        idiprocsQty = [...new Set(idiprocsQty)];

        // 7. OPs via TPRINOTA (vínculo oficial Sankhya: NF → OP)
        const tprinotaR = nunotas.length ? await executarSQL(`
            SELECT DISTINCT N.IDIPROC
            FROM TPRINOTA N
            WHERE N.NUNOTA IN (${nunotas.join(',')})
            AND N.IDIPROC IS NOT NULL
        `) : { registros: [] };
        const idiprocsTPRI = (tprinotaR.registros || []).map(r => r.IDIPROC);

        // Merge: TPRINOTA (oficial) + qty matching (fallback), sem duplicatas
        let idiprocsTransferencia = [...new Set([...idiprocsTPRI, ...idiprocsQty])];

        // 8. Expansão por lote fornecedor (TPRINOTA.AD_LOTEFOR)
        // Se qualquer NUNOTA desta NF tem AD_LOTEFOR preenchido em TPRINOTA,
        // busca todos os outros vínculos com o mesmo lote → expande idiprocsTransferencia.
        if (nunotas.length > 0) {
            const lotesR = await executarSQL(`
                SELECT DISTINCT AD_LOTEFOR
                FROM TPRINOTA
                WHERE NUNOTA IN (${nunotas.join(',')})
                AND AD_LOTEFOR IS NOT NULL
                AND LTRIM(RTRIM(AD_LOTEFOR)) <> ''
            `);
            const lotes = (lotesR.registros || [])
                .map(r => r.AD_LOTEFOR)
                .filter(l => l && String(l).trim() !== '');
            if (lotes.length > 0) {
                const loteLiterals = lotes.map(l => `'${String(l).replace(/'/g, "''")}'`).join(',');
                const siblingsR = await executarSQL(`
                    SELECT DISTINCT IDIPROC
                    FROM TPRINOTA
                    WHERE AD_LOTEFOR IN (${loteLiterals})
                    AND IDIPROC IS NOT NULL
                `);
                const idiprocsLote = (siblingsR.registros || []).map(r => r.IDIPROC);
                idiprocsTransferencia = [...new Set([...idiprocsTransferencia, ...idiprocsLote])];
            }
        }

        res.json({
            cabecalho: cab.registros || [],
            itens: itens.registros || [],
            vinculosNF: vinculos.registros || [],
            opsVinculadas: ops.registros || [],
            opsConsumoMP: opsConsumo.registros || [],
            idiprocsTransferencia   // IDIPROCs: TPRINOTA (oficial) + qty match (fallback)
        });
    } catch (e) {
        console.error('[busca-nf] ERRO:', e.message);
        res.status(500).json({ error: e.message });
    }
});

// ─── Iniciar servidor ────────────────────────────────────────────────────────
app.listen(port, () => {
    console.log(`\n╔════════════════════════════════════════════════╗`);
    console.log(`║  GTM Backend Cloud rodando na porta ${port}       ║`);
    console.log(`╚════════════════════════════════════════════════╝\n`);
    console.log(`  Health:           http://localhost:${port}/health`);
    console.log(`  Processos:        http://localhost:${port}/api/processos`);
    console.log(`  Rastreabilidade:  http://localhost:${port}/api/rastreabilidade`);
    console.log(`  Consumo MP:       http://localhost:${port}/api/consumo-mp`);
    console.log(`  Busca NF:         http://localhost:${port}/api/busca-nf?numnota=5722`);
    console.log(`  Busca NUNOTA:     http://localhost:${port}/api/nunota?nunota=70631\n`);
});
