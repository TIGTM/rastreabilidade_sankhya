/**
 * Autenticação OAuth 2.0 — API Sankhya
 * Token auto-renova antes de expirar (290s de 300s).
 */
import axios from 'axios';

const AUTH_URL = 'https://api.sankhya.com.br/authenticate';
const RENOVAR_ANTES_MS = 290 * 1000;

let tokenOAuth = null;
let tokenOAuthExp = null;

async function autenticarOAuth() {
    const clientId     = process.env.SANKHYA_CLIENT_ID;
    const clientSecret = process.env.SANKHYA_CLIENT_SECRET;
    const appkey       = process.env.SANKHYA_APPKEY;

    if (!clientId || !clientSecret || !appkey) {
        throw new Error(
            'Credenciais OAuth não configuradas. Defina SANKHYA_CLIENT_ID, ' +
            'SANKHYA_CLIENT_SECRET e SANKHYA_APPKEY no arquivo .env'
        );
    }

    const corpo = new URLSearchParams({
        grant_type:    'client_credentials',
        client_id:     clientId,
        client_secret: clientSecret,
    });

    const resposta = await axios.post(AUTH_URL, corpo.toString(), {
        headers: {
            accept:         'application/json',
            'content-type': 'application/x-www-form-urlencoded',
            'X-Token':      appkey,
        },
    }).catch((err) => {
        const detalhe = err.response?.data ? JSON.stringify(err.response.data) : err.message;
        throw new Error(`Falha OAuth (${err.response?.status ?? 'network'}): ${detalhe}`);
    });

    const { access_token } = resposta.data;
    if (!access_token) throw new Error('Resposta OAuth não contém access_token');

    tokenOAuth    = access_token;
    tokenOAuthExp = Date.now() + RENOVAR_ANTES_MS;
    return tokenOAuth;
}

export async function obterToken() {
    if (!tokenOAuth || Date.now() >= tokenOAuthExp) {
        await autenticarOAuth();
    }
    return tokenOAuth;
}

export function invalidarToken() {
    console.warn('[auth] Token invalidado para nova tentativa.');
    tokenOAuth = null;
    tokenOAuthExp = null;
}
