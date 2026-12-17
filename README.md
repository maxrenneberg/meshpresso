# Meshpresso

A chat app for [Meshtastic](https://meshtastic.org) LoRa radios: channels, direct messages, delivery ticks, replies and
emoji reactions. No phone network, no Wi-Fi, no account, no tracking. The app talks to your own radio over Bluetooth.
The user interface is in German for now.

*Deutsch:* Chat für Meshtastic-Funkgeräte, ohne Handynetz und ohne WLAN. Die App verbindet sich per Bluetooth mit
deinem Funkgerät.

**Get it:** [App Store](https://apps.apple.com/app/meshpresso/id6836974836) (free, iPhone) · Website: [meshpresso.app](https://meshpresso.app)

Tested with the ThinkNode M1 and Heltec V3. On Android the Bluetooth connection is not tested yet.

| Part | Folder | What it does |
|---|---|---|
| Core | `app/src/mesh` | Meshtastic protocol, nodes, channels, chats, delivery status. Shared by app and web chat. |
| App | `app` | Expo / React Native for iOS and Android |
| Web chat and bridge | `webchat` | Node service with a radio on USB or Wi-Fi, web interface, WebSocket bridge for the app |
| Container | `bruecke` | Dockerfile for running the bridge, for example on a Raspberry Pi |
| Website | `website` | meshpresso.app: start page, help, privacy policy, and `kanaele.json`, the curated list behind "Kanäle in der Nähe" (only channels whose keys the group itself publishes) |

## Try it

```bash
cd app && npm ci && npm test        # tests, no radio needed
npx expo run:ios                    # needs Xcode; Bluetooth needs a real iPhone
```

Web chat with a radio on USB or Wi-Fi:

```bash
cd webchat && npm ci
WEBCHAT_PASSWORT=choose-one MESH_SERIELL=/dev/ttyACM0 node server.js
WEBCHAT_PASSWORT=choose-one MESH_TCP=192.168.1.60 node server.js
```

Always set a password, and put HTTPS in front of the bridge before you open it to the internet.

## Good to know

- Messages are limited to 200 bytes: no pictures, no voice messages.
- Everyone with a Meshtastic radio in range can read the public channel.
- One tick: a neighbour relayed the message. Two ticks: the recipient confirmed it.

## License

GPL-3.0-only, see [LICENSE](LICENSE). Copyright 2026 Nautilus Tech Holding Pte. Ltd.

Meshtastic® is a registered trademark of Meshtastic LLC. Meshpresso is independent and not affiliated with Meshtastic LLC.
