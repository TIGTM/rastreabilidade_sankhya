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

/**
 * Salva/insere um registro via CRUDServiceProvider.saveRecord.
 * @param {string} entidade - Nome da entidade Sankhya (ex: 'OrdemProducaoNota')
 * @param {object} campos   - Objeto key→valor dos campos a salvar
 * @returns {Promise<object>} - Resposta completa do Sankhya
 */
export async function salvarRegistro(entidade, campos, retry = true) {
    const token  = await obterToken();
    const appkey = process.env.SANKHYA_APPKEY;

    const fieldList = Object.keys(campos).join(',');
    const record = {};
    Object.values(campos).forEach((v, i) => { record[`f${i}`] = String(v ?? ''); });

    const payload = {
        serviceName: 'CRUDServiceProvider.saveRecord',
        requestBody: {
            dataSet: {
                rootEntity: entidade,
                includeFields: Object.keys(campos),
                entity: {
                    fieldset: { list: fieldList },
                    record
                }
            }
        }
    };

    let resposta;
    try {
        resposta = await axios.post(URL_GATEWAY, payload, {
            params:  { serviceName: 'CRUDServiceProvider.saveRecord', outputType: 'json' },
            headers: {
                Authorization:  `Bearer ${token}`,
                'Content-Type': 'application/json',
                'X-Token':      appkey,
            },
        });
    } catch (err) {
        if (retry && err.response?.status === 401) {
            invalidarToken();
            return salvarRegistro(entidade, campos, false);
        }
        const detalhe = err.response?.data?.statusMessage || err.message;
        throw new Error(`[crud] HTTP error: ${detalhe}`);
    }

    const dados = resposta.data;
    if (retry && dados.status === '3') {
        invalidarToken();
        return salvarRegistro(entidade, campos, false);
    }
    if (dados.status !== '1') {
        const msg = dados?.statusMessage || dados?.responseBody?.tsException?.message || 'Erro desconhecido';
        throw new Error(`[crud] ${msg}`);
    }

    console.log(`[crud] saveRecord OK — ${entidade}`);
    return dados;
}
