/**
 * GTM Backend Cloud — Servidor Express
 *
 * Este backend é independente do projeto de rastreabilidade.
 * Serve como ponte entre o template HTML (dentro do Sankhya ERP)
 * e a API do Sankhya via OAuth 2.0.
 *
 * Deploy: Railway, Render, Fly.io, Vercel, etc.
 *
 * Rotas:
 *   GET  /health          → Health check (teste de conexão do frontend)
 *   GET  /api/consulta    → Consulta genérica com filtros
 *   POST /api/registro    → Criar/salvar registro
 *   GET  /api/relatorio   → Dados para relatório por período
 */
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { executarSQL } from './sankhya-api.js';

const app  = express();
const port = process.env.PORT || 3000;

// ─── Middlewares ──────────────────────────────────────────────────────────────

// CORS: permite chamadas do Sankhya ERP (qualquer origem, pois o ERP roda em iframe)
app.use(cors());
app.use(express.json());

// Log simples de requisições
app.use((req, _res, next) => {
    console.log(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    next();
});

// ─── Health Check ────────────────────────────────────────────────────────────
// O frontend chama GET /health para testar se o backend está online.
app.get('/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── GET /api/consulta ───────────────────────────────────────────────────────
// Consulta genérica — o frontend manda filtros via query string.
// Adapte o SQL abaixo para a tabela/entidade que quiser expor.
//
// Query params esperados pelo frontend:
//   inicio  (YYYYMMDD)  — data início
//   fim     (YYYYMMDD)  — data fim
//   codigo  (number)    — código do registro
//   busca   (string)    — texto livre para filtro LIKE
//   usuario (string)    — nome do usuário logado no Sankhya
app.get('/api/consulta', async (req, res) => {
    try {
        const { inicio, fim, codigo, busca, usuario } = req.query;

        // ╔══════════════════════════════════════════════════════════════╗
        // ║  ADAPTE O SQL ABAIXO PARA SUA NECESSIDADE                  ║
        // ║  Este é um exemplo consultando TGFCAB (Cabeçalho de Nota)  ║
        // ╚══════════════════════════════════════════════════════════════╝
        let sql = `
            SELECT TOP 100
                C.NUNOTA,
                C.NUMNOTA,
                C.DTNEG,
                C.TIPMOV,
                C.STATUSNOTA AS STATUS,
                C.VLRNOTA,
                T.DESCROPER AS OPERACAO,
                ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS PARCEIRO
            FROM TGFCAB C
            LEFT JOIN TGFTOP T ON T.CODTIPOPER = C.CODTIPOPER AND T.DHALTER = C.DHTIPOPER
            LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
            WHERE 1=1
        `;

        if (inicio) sql += ` AND C.DTNEG >= '${sanitizarData(inicio)}'`;
        if (fim)    sql += ` AND C.DTNEG <= '${sanitizarData(fim)}'`;
        if (codigo) sql += ` AND C.NUNOTA = ${sanitizarNumero(codigo)}`;
        if (busca)  sql += ` AND (P.NOMEPARC LIKE '%${sanitizarTexto(busca)}%' OR P.RAZAOSOCIAL LIKE '%${sanitizarTexto(busca)}%')`;

        sql += ` ORDER BY C.DTNEG DESC`;

        console.log(`[consulta] usuario=${usuario}, sql=${sql.substring(0, 120)}...`);
        const resultado = await executarSQL(sql);
        res.json(resultado.registros || []);
    } catch (error) {
        console.error('[consulta] ERRO:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ─── POST /api/registro ──────────────────────────────────────────────────────
// Recebe dados do formulário de cadastro e executa um INSERT/UPDATE.
// Adapte o SQL para a tabela destino.
//
// Body esperado pelo frontend:
//   { descricao, codigo, tipo, data, observacao, usuario }
app.post('/api/registro', async (req, res) => {
    try {
        const { descricao, codigo, tipo, data, observacao, usuario } = req.body;

        if (!descricao) {
            return res.status(400).json({ error: 'Descrição é obrigatória.' });
        }

        // ╔══════════════════════════════════════════════════════════════╗
        // ║  ADAPTE O SQL ABAIXO PARA A TABELA QUE DESEJA INSERIR     ║
        // ║  Este exemplo é um placeholder — troque pela sua tabela    ║
        // ╚══════════════════════════════════════════════════════════════╝
        //
        // Exemplo conceitual (descomente e adapte quando souber a tabela):
        //
        // const sql = `
        //     INSERT INTO SUA_TABELA (DESCRICAO, CODREFERENCIA, TIPO, DATA, OBS, USUARIO)
        //     VALUES (
        //         '${sanitizarTexto(descricao)}',
        //         ${codigo ? sanitizarNumero(codigo) : 'NULL'},
        //         ${tipo ? `'${sanitizarTexto(tipo)}'` : 'NULL'},
        //         ${data ? `'${sanitizarData(data)}'` : 'NULL'},
        //         ${observacao ? `'${sanitizarTexto(observacao)}'` : 'NULL'},
        //         '${sanitizarTexto(usuario || 'SISTEMA')}'
        //     )
        // `;
        // await executarSQL(sql);

        console.log(`[registro] usuario=${usuario}, descricao=${descricao}`);
        res.json({
            sucesso: true,
            mensagem: 'Registro recebido com sucesso.',
            dados: { descricao, codigo, tipo, data, observacao, usuario }
        });
    } catch (error) {
        console.error('[registro] ERRO:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ─── GET /api/relatorio ──────────────────────────────────────────────────────
// Retorna dados agregados para o painel de relatório.
//
// Query params:
//   dias    (number) — período em dias (7, 15, 30, 90)
//   usuario (string) — nome do usuário logado
app.get('/api/relatorio', async (req, res) => {
    try {
        const dias    = parseInt(req.query.dias) || 30;
        const usuario = req.query.usuario;

        // Calcula data de início baseado nos dias
        const hoje   = new Date();
        const inicio = new Date(hoje);
        inicio.setDate(inicio.getDate() - dias);
        const dtInicio = inicio.toISOString().slice(0, 10).replace(/-/g, '');

        // ╔══════════════════════════════════════════════════════════════╗
        // ║  ADAPTE O SQL ABAIXO PARA SUA NECESSIDADE                  ║
        // ║  Exemplo: notas dos últimos N dias                         ║
        // ╚══════════════════════════════════════════════════════════════╝
        const sql = `
            SELECT TOP 200
                C.NUNOTA,
                C.NUMNOTA,
                C.DTNEG,
                C.TIPMOV,
                CASE
                    WHEN C.STATUSNOTA = 'L' THEN 'Finalizado'
                    WHEN C.STATUSNOTA = 'P' THEN 'Pendente'
                    WHEN C.STATUSNOTA = 'A' THEN 'Ativo'
                    ELSE C.STATUSNOTA
                END AS STATUS,
                C.VLRNOTA,
                ISNULL(NULLIF(P.NOMEPARC,''), P.RAZAOSOCIAL) AS PARCEIRO
            FROM TGFCAB C
            LEFT JOIN TGFPAR P ON P.CODPARC = C.CODPARC
            WHERE C.DTNEG >= '${dtInicio}'
            ORDER BY C.DTNEG DESC
        `;

        console.log(`[relatorio] usuario=${usuario}, dias=${dias}, desde=${dtInicio}`);
        const resultado = await executarSQL(sql);
        res.json(resultado.registros || []);
    } catch (error) {
        console.error('[relatorio] ERRO:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ─── Sanitização (proteção contra SQL Injection) ─────────────────────────────
function sanitizarTexto(val) {
    if (!val) return '';
    return String(val).replace(/'/g, "''").replace(/[;\-\-]/g, '').substring(0, 200);
}

function sanitizarNumero(val) {
    const n = parseInt(val);
    if (isNaN(n)) return 0;
    return n;
}

function sanitizarData(val) {
    // Aceita YYYYMMDD ou YYYY-MM-DD
    return String(val).replace(/[^0-9]/g, '').substring(0, 8);
}

// ─── Iniciar servidor ────────────────────────────────────────────────────────
app.listen(port, () => {
    console.log(`\n╔════════════════════════════════════════════╗`);
    console.log(`║  GTM Backend Cloud rodando na porta ${port}   ║`);
    console.log(`╚════════════════════════════════════════════╝\n`);
    console.log(`  Health:    http://localhost:${port}/health`);
    console.log(`  Consulta:  http://localhost:${port}/api/consulta`);
    console.log(`  Registro:  http://localhost:${port}/api/registro`);
    console.log(`  Relatório: http://localhost:${port}/api/relatorio\n`);
});
