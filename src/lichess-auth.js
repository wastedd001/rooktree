function getClientId() {
    const host = window.location.host.replace(/[^a-z0-9.-]/gi, '-');
    return `rooktree-opening-workbench-${host}`;
}
const PENDING_AUTH_KEY = 'rooktree-lichess-pkce';

function base64Url(bytes) {
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomString(byteCount = 32) {
    const bytes = new Uint8Array(byteCount);
    crypto.getRandomValues(bytes);
    return base64Url(bytes);
}

function getRedirectUri() {
    return `${window.location.origin}${window.location.pathname}`;
}

export async function beginLichessLogin() {
    if (!window.crypto?.subtle) {
        throw new Error('Secure browser cryptography is required. Open Rooktree at its local 127.0.0.1 address.');
    }

    const verifier = randomString(48);
    const state = randomString(32);
    const challengeBytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const challenge = base64Url(new Uint8Array(challengeBytes));
    const redirectUri = getRedirectUri();

    sessionStorage.setItem(PENDING_AUTH_KEY, JSON.stringify({ verifier, state, redirectUri }));

    const params = new URLSearchParams({
        response_type: 'code',
        client_id: getClientId(),
        redirect_uri: redirectUri,
        code_challenge_method: 'S256',
        code_challenge: challenge,
        state
    });

    window.location.assign(`https://lichess.org/oauth?${params.toString()}`);
}

export async function completeLichessLogin() {
    const query = new URLSearchParams(window.location.search);
    const code = query.get('code');
    const returnedState = query.get('state');
    const oauthError = query.get('error');

    if (!code && !oauthError) return null;

    window.history.replaceState({}, document.title, getRedirectUri());

    if (oauthError) {
        sessionStorage.removeItem(PENDING_AUTH_KEY);
        throw new Error(`Lichess sign-in was not completed (${oauthError}).`);
    }

    let pending;
    try {
        pending = JSON.parse(sessionStorage.getItem(PENDING_AUTH_KEY) || 'null');
    } catch {
        pending = null;
    }
    sessionStorage.removeItem(PENDING_AUTH_KEY);

    if (!pending?.verifier || !pending?.state || pending.state !== returnedState) {
        throw new Error('The Lichess sign-in response could not be verified. Please try again.');
    }

    const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: pending.verifier,
        client_id: getClientId(),
        redirect_uri: pending.redirectUri
    });

    const response = await fetch('https://lichess.org/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body
    });

    if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Lichess sign-in failed (${response.status}). ${detail.slice(0, 180)}`);
    }

    const payload = await response.json();
    if (!payload.access_token) throw new Error('Lichess did not return an access token.');
    return payload.access_token;
}
