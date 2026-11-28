import { exec } from 'child_process';

export class DesktopAuthClient {
  constructor(options = {}) {
    this.serverUrl = options.serverUrl || 'http://localhost:4000';
    this.appName = options.appName || 'Desktop App';
    this.platform = options.platform || (typeof process !== 'undefined' ? process.platform : 'Desktop');
  }

  openBrowser(url) {
    if (typeof process !== 'undefined' && process.platform) {
      const start = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open';
      exec(`${start} "${url}"`);
    } else if (typeof window !== 'undefined') {
      window.open(url, '_blank');
    }
  }

  async loginWithBrowser(callbacks = {}) {
    const { onCodeReceived, onWaitingApproval } = callbacks;
    const codeRes = await fetch(`${this.serverUrl}/api/auth/device/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_name: this.appName, platform: this.platform })
    });
    const { device_code, user_code, verification_uri_complete, expires_in, interval = 2 } = await codeRes.json();

    if (onCodeReceived) onCodeReceived({ userCode: user_code, verificationUrl: verification_uri_complete });
    this.openBrowser(verification_uri_complete);

    const startTime = Date.now();
    while (Date.now() - startTime < expires_in * 1000) {
      await new Promise(r => setTimeout(r, interval * 1000));
      if (onWaitingApproval) onWaitingApproval();

      const pollRes = await fetch(`${this.serverUrl}/api/auth/device/poll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_code })
      });
      const pollData = await pollRes.json();
      if (pollData.status === 'pending') continue;
      if (pollData.status === 'approved') {
        return { token: pollData.access_token, user: pollData.user, sessionId: pollData.session_id };
      }
      throw new Error(pollData.error_description || 'Authorization denied');
    }
    throw new Error('Code expired');
  }

  async verifyToken(token) {
    try {
      const res = await fetch(`${this.serverUrl}/api/auth/verify`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      return await res.json();
    } catch (e) {
      return { valid: false, error: e.message };
    }
  }

  async logout(token) {
    try {
      await fetch(`${this.serverUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}` }
      });
      return true;
    } catch (e) {
      return false;
    }
  }
}
