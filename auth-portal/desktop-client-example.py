import json
import time
import urllib.request
import urllib.error
import webbrowser
import platform

AUTH_SERVER_URL = "http://localhost:4000"

def request_json(url, data=None, headers=None):
    if headers is None:
        headers = {}
    headers["Content-Type"] = "application/json"
    body = json.dumps(data).encode("utf-8") if data else None
    req = urllib.request.Request(url, data=body, headers=headers)
    with urllib.request.urlopen(req) as response:
        return json.loads(response.read().decode("utf-8"))

def authenticate_desktop():
    print("🐍 Python Desktop App — Starting Authentication\n")
    init_res = request_json(f"{AUTH_SERVER_URL}/api/auth/device/code", {
        "app_name": "Mae Python Desktop Client",
        "platform": f"{platform.system()} {platform.release()}"
    })
    device_code = init_res["device_code"]
    user_code = init_res["user_code"]
    verify_url = init_res["verification_uri_complete"]
    expires_in = init_res.get("expires_in", 600)
    interval = init_res.get("interval", 2)

    print(f"🔑 USER CODE: {user_code}")
    print(f"🌐 Opening: {verify_url}\n")
    webbrowser.open(verify_url)

    start_time = time.time()
    while time.time() - start_time < expires_in:
        time.sleep(interval)
        try:
            poll_res = request_json(f"{AUTH_SERVER_URL}/api/auth/device/poll", {"device_code": device_code})
            if poll_res.get("status") == "pending":
                print(".", end="", flush=True)
                continue
            if poll_res.get("status") == "approved":
                print(f"\n✅ Granted! Token: {poll_res['access_token']}")
                return poll_res
        except Exception as e:
            print(f"\nError: {e}")
            break

if __name__ == "__main__":
    authenticate_desktop()
