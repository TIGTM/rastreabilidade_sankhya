/**
 * Cliente Sankhya — Execução de SQL via DbExplorerSP.executeQuery
 * Permite consultar qualquer tabela do ERP Sankhya.
 */
import axios from 'axios';
import { obterToken, invalidarToken } from './auth.js';

const URL_GATEWAY = 'https://api.sankhya.com.br/gateway/v1/mge/service.sbr';

/**
 * Executa SQL direto no Sankhya.
 * @param {string} sql - SQL (ex: "SELECT NUNOTA, DTNEG FROM TGFCAB WHERE ROWNUM <= 10")
 * @returns {Promise<{colunas: string[], registros: object[]}>}
 */
export async function executarSQL(sql, retry = true) {
    const token  = await obterToken();
    const appkey = process.env.SANKHYA_APPKEY;

    let resposta;
    try {
        resposta = await axios.post(URL_GATEWAY,
            { serviceName: 'DbExplorerSP.executeQuery', requestBody: { sql } },
            {
                params:  { serviceName: 'DbExplorerSP.executeQuery', outputType: 'json' },
                headers: {
                    Authorization:  `Bearer ${token}`,
                    'Content-Type': 'application/json',
                    'X-Token':      appkey,
                },
            }
        );
    } catch (err) {
        if (retry && err.response?.status === 401) {
            invalidarToken();
            return executarSQL(sql, false);
        }
        const detalhe = err.response?.data?.statusMessage || err.message;
        throw new Error(`[sql] HTTP error: ${detalhe}`);
    }

    const dados = resposta.data;

    if (retry && dados.status === '3') {
        invalidarToken();
        return executarSQL(sql, false);
    }

    const body = dados?.responseBody;
    if (!body || (!body.rows && !body.fieldsMetadata)) {
        const msg = dados?.statusMessage || body?.tsException?.message || 'Sem dados';
        throw new Error(`[sql] ${msg}`);
    }

    const colunas   = (body.fieldsMetadata ?? []).map(f => f.name);
    const rows      = Array.isArray(body.rows) ? body.rows : [];
    const registros = rows.map(row =>
        Array.isArray(row)
            ? Object.fromEntries(colunas.map((col, i) => [col, row[i] ?? null]))
            : row
    );

    console.log(`[sql] OK — ${rows.length} linhas`);
    return { colunas, registros };
}
