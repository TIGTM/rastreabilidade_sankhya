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
import { executarSQL } from './sankhya-api.js';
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
        const { inicio, fim, codProd, lote, codPrc } = req.query;

        const dtInicio = (inicio && inicio !== 'undefined') ? inicio : '20260301';
        const dtFim    = (fim && fim !== 'undefined') ? fim : '20260331';

        console.log(`[DEBUG] Params: i=${dtInicio}, f=${dtFim}, p=${codProd}, l=${lote}, proc=${codPrc}`);
        const dados = await gerarDadosRastreabilidade(dtInicio, dtFim, codProd, lote, codPrc);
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

// ─── Iniciar servidor ────────────────────────────────────────────────────────
app.listen(port, () => {
    console.log(`\n╔════════════════════════════════════════════════╗`);
    console.log(`║  GTM Backend Cloud rodando na porta ${port}       ║`);
    console.log(`╚════════════════════════════════════════════════╝\n`);
    console.log(`  Health:           http://localhost:${port}/health`);
    console.log(`  Processos:        http://localhost:${port}/api/processos`);
    console.log(`  Rastreabilidade:  http://localhost:${port}/api/rastreabilidade`);
    console.log(`  Consumo MP:       http://localhost:${port}/api/consumo-mp\n`);
});
