# Smart Irrigation System

An ESP32-based IoT prototype that monitors soil and air conditions, decides when to water, cool, humidify or adjust water pH using threshold rules, and exposes live monitoring and manual control through a browser dashboard over MQTT. Built by a team of three at IIIT Hyderabad during Spring 2025 for the *Introduction to IoT* course.

## Table of contents

1. [Overview and motivation](#overview-and-motivation)
2. [Existing features](#existing-features)
3. [System architecture](#system-architecture)
4. [Hardware](#hardware)
5. [Firmware and control logic](#firmware-and-control-logic)
6. [MQTT communication](#mqtt-communication)
7. [Web dashboard](#web-dashboard)
8. [Weather and cloud integrations](#weather-and-cloud-integrations)
9. [Historical sensor dataset](#historical-sensor-dataset)
10. [Technology stack](#technology-stack)
11. [Repository structure](#repository-structure)
12. [Setup and usage](#setup-and-usage)
13. [Screenshots and diagrams](#screenshots-and-diagrams)
14. [Engineering concepts demonstrated](#engineering-concepts-demonstrated)
15. [Known limitations](#known-limitations)
16. [Team and academic context](#team-and-academic-context)
17. [Acknowledgements](#acknowledgements)

## Overview and motivation

Manual watering wastes water when it ignores real conditions such as soil dryness, temperature, humidity, light and incoming rain. This project closes that loop on a small scale: sensors feed a microcontroller, the microcontroller applies configurable thresholds and cooldowns to switch relay-driven pumps, and a web dashboard lets a user watch the readings, override the automation and change the crop/season thresholds remotely.

The project report lists these goals: monitor soil moisture, temperature and humidity; irrigate automatically from soil moisture; allow manual override from a dashboard; and collect and visualise data.

## Existing features

Each item below was checked against `firmware/esp/esp.ino` or `dashboard/`.

| Area | Feature | Where |
|---|---|---|
| Sensing | Soil moisture (analog), temperature (DS18B20), air humidity (DHT22), light (LDR, analog) | firmware |
| Sensing | pH value – **simulated**, not measured | firmware |
| Automation | Cooling burst when temperature exceeds a threshold | firmware |
| Automation | Watering when soil is dry, not too bright, and no rain forecast | firmware |
| Automation | Humidifier on when humidity is below a threshold, fixed runtime | firmware |
| Automation | Acid/base dosing pulse when (simulated) pH leaves a range | firmware |
| Manual control | Water, cool, humidifier, acid, base commands from the dashboard | both |
| Configuration | Thresholds and crop/season pushed to the ESP32 at runtime over MQTT | both |
| Weather | Rain forecast from OpenWeatherMap; "rain" pauses automatic watering | dashboard → firmware |
| Telemetry | JSON sensor publish every 5 s over MQTT (TLS port 8883) | firmware |
| Logging | Periodic (every 60 s) and event-based logging to a Google Sheet via an Apps Script URL | firmware |
| Dashboard | Live gauges, status text, alerts, event log, 5 live line charts (Chart.js), weather card | dashboard |

## System architecture

```mermaid
flowchart LR
    subgraph Field["Prototype hardware"]
        S["Sensors<br/>soil moisture, DS18B20, DHT22, LDR"]
        E["ESP32<br/>firmware esp.ino"]
        R["Relay board<br/>pump, acid, base, humidifier"]
        S --> E
        E --> R
    end
    B[("MQTT broker<br/>HiveMQ Cloud")]
    D["Web dashboard<br/>HTML / JS / Chart.js"]
    W["OpenWeatherMap<br/>forecast API"]
    G["Google Apps Script<br/>-> Google Sheet"]

    E -- "publish data, status, events<br/>(MQTT over TLS :8883)" --> B
    B -- "subscribe control, config, weather" --> E
    B <-- "MQTT over WebSocket :8884" --> D
    W -- "HTTPS fetch (browser)" --> D
    E -- "HTTPS GET log" --> G
```

There is no custom backend server in this repository: the browser talks directly to the MQTT broker and to the weather API, and the ESP32 talks directly to the broker and to Google Apps Script.

## Hardware

### Components (as used by the firmware)

| Component | Role | Pin (from firmware) |
|---|---|---|
| ESP32 | Microcontroller; Wi-Fi, sensing, control, MQTT, HTTPS logging | – |
| Soil moisture sensor (analog) | Soil dryness; higher reading = drier | GPIO 34 |
| DS18B20 (OneWire) | Temperature (labelled "soil temperature" in firmware output) | GPIO 32 |
| DHT22 | Air humidity (only humidity is read) | GPIO 23 |
| LDR (analog) | Light level; higher reading = brighter | GPIO 35 |
| Relay – shared water pump | Used for both watering (2 s) and cooling (0.3 s) | GPIO 26 |
| Relay – acid pump | pH-down dosing (1 s pulse) | GPIO 27 |
| Relay – base pump | pH-up dosing (1 s pulse) | GPIO 25 |
| Relay – humidifier | Humidifier on/off | GPIO 14 |

Relays are treated as active-low: the firmware drives pins `HIGH` at start-up (off) and `LOW` to switch a device on.

Wiring beyond these pin numbers (power supply, relay voltages, resistors, diodes) is **not** specified in the firmware and is not documented here. Pump and humidifier models are not identified in the repository.

### Circuit diagram

[`docs/images/circuit.jpeg`](docs/images/circuit.jpeg) is the circuit drawn for the project report (Cirkit Designer). **It does not match the firmware**: it shows a DHT11, two soil moisture sensors, two 2-channel relay modules, two solenoid valves, a small pump, a buzzer, flyback diodes and a bench supply, and has no acid/base pumps or humidifier. Treat it as a record of the original design, not as a wiring guide for the current firmware.

![Circuit diagram from the project report](docs/images/circuit.jpeg)

## Firmware and control logic

File: [`firmware/esp/esp.ino`](firmware/esp/esp.ino) (single Arduino sketch, ~690 lines).

**Initialization (`setup`)** – starts serial (115200), the DHT and DS18B20 sensors, configures pins and sets all relays off, connects to Wi-Fi (up to 20 × 500 ms attempts), configures the MQTT client, seeds the pH simulator with a start value between 6.5 and 7.5, and sends a `system_start` row to Google Sheets.

**Main loop** – reconnects MQTT if needed (up to 3 attempts, 5 s apart), services MQTT, and every 5 s runs one monitoring cycle:

1. Read soil moisture, light, temperature and humidity (a failed DHT read is replaced by `0.0`).
2. Generate a **simulated** pH value.
3. Publish all values as JSON on `esp32/smart-irrigation/data`.
4. Every 60 s, also log a `regular_reading` row to Google Sheets.
5. Apply decision rules in this order:

| Priority | Rule | Action |
|---|---|---|
| 1 | `temperature > temperatureThreshold` and 60 s since last cooling, **or** manual `cool` | Pump relay on for 0.3 s; publish `cooling` event; log to Sheets |
| 2 | (Only if rule 1 did not fire) `moisture > moistureThreshold`, no rain expected, 60 s since last watering, >5 s since cooling; **or** manual `water` | If `light < lightThreshold` (or manual): pump on for 2 s, publish `watering` event, log. If too bright: skip and print a notice |
| 3 | `pH < phLow` (+30 s cooldown) or manual `base` → base pump 1 s; `pH > phHigh` or manual `acid` → acid pump 1 s | Publishes `ph_base` / `ph_acid` event and status; the simulated pH is then shifted by 0.5–1.5 |
| 4 | `humidity < humidityThreshold` and 5 min since last cycle, or manual `humid` | Humidifier on for 60 s, then off; publishes `humid_on` / `humid_off` |

Manual commands set one-shot flags that are consumed on the next 5 s cycle; manual watering ignores the light and rain checks. There is no separate "manual mode" switch: manual commands simply trigger actions alongside the automatic rules.

**Defaults** (overwritten by dashboard config): moisture 1400, temperature 30 °C, humidity 40 %, light 3000, pH 6.5–7.5.

**Season/crop** are stored from `esp32/config` but are not used by any control rule; they only appear in the Sheets log label.

### Physical vs simulated data

| Value | Source |
|---|---|
| Soil moisture, temperature, humidity, light | Physical sensors |
| **pH** | **Simulated** (`simulateRealisticPH()`): bounded random walk between 5.0 and 9.5, nudged when acid/base is "dosed" |
| Rain forecast | External API via dashboard (not a local sensor) |

Because pH is simulated, the acid/base logic demonstrates control flow and actuator timing, not real water-chemistry control.

## MQTT communication

Broker: a TLS-enabled MQTT broker (the code is written for HiveMQ Cloud). ESP32 connects on 8883; the dashboard on WSS 8884. Both use username/password.

| Topic | Direction | Payload |
|---|---|---|
| `esp32/smart-irrigation/data` | ESP32 → dashboard | JSON: `moisture`, `temperature`, `humidity`, `ldr`, `ph`, `humidifier` (every 5 s) |
| `esp32/status` | ESP32 → dashboard | "ESP32 connected" on connect |
| `esp32/status/ph` | ESP32 → dashboard | `idle`, `cooldown`, `adding_acid`, `adding_base` |
| `esp32/status/humid` | ESP32 → dashboard | `on` / `off` |
| `esp32/events` | ESP32 → dashboard | JSON `{event: cooling \| watering \| ph_acid \| ph_base \| humid_on \| humid_off, ...}` |
| `esp32/control` | dashboard → ESP32 | `water`, `cool`, `acid`, `base`, `humid` |
| `esp32/config` | dashboard → ESP32 | JSON thresholds: `moisture`, `temperature`, `humidity`, `light`, `phLow`, `phHigh`, `season`, `crop` |
| `esp32/config/status` | ESP32 → dashboard | "Thresholds updated" |
| `esp32/weather` | dashboard → ESP32 | `rain` / `clear` |
| `esp32/weather/status` | ESP32 → dashboard | `rain_expected` / `no_rain` |

## Web dashboard

Files: [`dashboard/index.html`](dashboard/index.html), [`dashboard/script.js`](dashboard/script.js), [`dashboard/style.css`](dashboard/style.css). A static page; no build step or server code.

- **Live readings** – five cards (moisture, temperature, humidity, light, pH) with value, gauge and status text, updated from each MQTT data message. The pH card shows the simulated firmware value.
- **Connection status** – MQTT connected/connecting indicator with reconnect handling.
- **Manual control** – buttons for watering, cooling, humidifier, acid and base (`esp32/control`), with button feedback and pH/humidifier status indicators.
- **Crop and season settings** – dropdowns for 4 seasons (summer, monsoon, winter, autumn) × 5 crops (wheat, corn, rice, sugarcane, cotton). A lookup table in `script.js` maps each pair to moisture, temperature, humidity, light and pH thresholds and publishes them to `esp32/config`. The table values are the project's own assumptions, not agronomic references.
- **Alerts** – threshold-based alerts computed in the browser from incoming data and the selected thresholds.
- **Event log** – ESP32 events (`esp32/events`) listed with time and icon; timestamps are the browser's receive time.
- **History charts** – five Chart.js line charts (moisture, temperature, humidity, light, pH). They keep only the **latest 10 points in browser memory**; nothing is persisted and the page does not read the CSV dataset.
- **Weather** – OpenWeatherMap forecast card with manual refresh and hourly re-check.

## Weather and cloud integrations

- **OpenWeatherMap** (5-day/3-hour forecast API, city set in `script.js`, default `Hyderabad`): the browser uses the **first forecast entry's** probability of precipitation; ≥ 70 % → `rain` published to `esp32/weather`, which pauses *automatic* watering in firmware. Manual watering still works. The weather decision therefore only reaches the ESP32 while a dashboard tab is open.
- **HiveMQ Cloud (MQTT)** – message broker between firmware and dashboard.
- **Google Sheets via Apps Script** – the ESP32 sends sensor values and an event label (`regular_reading`, `watering`, `cooling`, `humidifier_on`, `adding_acid`, `adding_base`, `config_update:...`, `system_start`) as an HTTPS GET query. The Apps Script itself is not in this repository.

## Historical sensor dataset

File: [`data/sensordata.csv`](data/sensordata.csv).

| Property | Verified value |
|---|---|
| Records | **3,692** data rows (no header row, no blank or malformed rows) |
| Columns | 9 per row, **unlabelled** |
| Time span | 2025-04-09 13:29:27 → 2025-04-21 16:12:52 (column 6, 15–16 s sampling in the sample rows) |
| Rows 1–2,622 | Columns 7–9 contain `\N` (SQL NULL marker) |
| Rows 2,623–3,692 (1,070 rows) | Columns 7–9 populated |

Column layout (inferred, not documented in the repo): 1 = running record id; 2–5 = numeric sensor/state values; 6 = timestamp; 7–9 = additional values present only in later rows. Column 2 spans 0–4095 (consistent with raw ADC readings in earlier rows) while later rows contain small values, and sentinel-looking values (`0`, `-1`, `-100`) occur, so the data should be inspected before any analysis. The meaning of columns 2–5 and 7–9 is not confirmed by the repository; the report's data plots (see [`docs/images/sensordata.jpeg`](docs/images/sensordata.jpeg)) show soil moisture (%), temperature and humidity for 19–21 April 2025.

The CSV matches the report's original SQL/ThingSpeak-style design (`\N` values are typical of a database export) and **not** the current firmware's Google Sheets log. It is a record of the prototype's data collection and is not loaded by the dashboard. How it was collected is not documented beyond that.

## Technology stack

| Layer | Technology |
|---|---|
| Firmware | C++ / Arduino framework for ESP32 |
| Firmware libraries | WiFi, WiFiClientSecure, PubSubClient, OneWire, DallasTemperature, DHT sensor library, ArduinoJson |
| Messaging | MQTT (TLS 8883 from device, WebSocket-secure 8884 from browser), HiveMQ Cloud |
| Dashboard | HTML, CSS, vanilla JavaScript, MQTT.js (unpkg CDN), Chart.js (jsDelivr CDN), Google Fonts (Inter) |
| External services | OpenWeatherMap API, Google Apps Script / Google Sheets |

## Repository structure

```
.
├── firmware/esp/esp.ino        ESP32 firmware (single sketch)
├── dashboard/                  Static web dashboard
│   ├── index.html
│   ├── script.js
│   └── style.css
├── data/sensordata.csv         Historical sensor records
└── docs/
    ├── Project_Report.pdf      Original course project report
    └── images/                 circuit.jpeg, architecture.png, sensordata.jpeg
```

## Setup and usage

### Prerequisites

- ESP32 development board, the sensors and relay-driven loads listed above (wiring per the pin table)
- Arduino IDE (or compatible) with ESP32 board support
- Libraries: PubSubClient, OneWire, DallasTemperature, DHT sensor library, ArduinoJson (v6 API: `DynamicJsonDocument`)
- A TLS-capable MQTT broker account (e.g. HiveMQ Cloud) with a username/password that allows both a device client and a WebSocket client
- A free OpenWeatherMap API key
- Optional: a deployed Google Apps Script web app that writes query parameters to a sheet (logging only)
- A modern browser with internet access (CDN scripts)

### Configuration (placeholders – supply your own values, never commit them)

In `firmware/esp/esp.ino`: `YOUR_WIFI_SSID`, `YOUR_WIFI_PASSWORD`, `YOUR_MQTT_BROKER`, `YOUR_MQTT_USERNAME`, `YOUR_MQTT_PASSWORD`, `YOUR_GOOGLE_APPS_SCRIPT_URL`.

In `dashboard/script.js`: `YOUR_MQTT_BROKER` (inside the `wss://…:8884/mqtt` URL), `YOUR_MQTT_USERNAME`, `YOUR_MQTT_PASSWORD`, `YOUR_OPENWEATHER_API_KEY`, and `CITY_NAME`.

### Build and upload firmware

1. Open `firmware/esp/esp.ino` and fill in the placeholders.
2. Select your ESP32 board and port, then compile and upload.
3. Open the serial monitor at 115200 baud to see Wi-Fi/MQTT status and each 5-second reading.

### Run the dashboard

Fill in the placeholders in `dashboard/script.js`, then open `dashboard/index.html` in a browser (or serve the folder with any static file server). Select a season and crop, then use **Apply** to push thresholds to the device.

## Screenshots and diagrams

| Image | Description |
|---|---|
| ![Circuit](docs/images/circuit.jpeg) | Report circuit diagram (original design – see [Circuit diagram](#circuit-diagram)) |
| ![Architecture](docs/images/architecture.png) | Report architecture sketch (Flask / MySQL / ThingSpeak). **Not implemented in this repo** – see the Mermaid diagram above for the code-verified architecture |
| ![Sensor data](docs/images/sensordata.jpeg) | Plots of soil moisture, temperature and humidity, 19–21 April 2025 |

The full report is in [`docs/Project_Report.pdf`](docs/Project_Report.pdf).

## Engineering concepts demonstrated

- Sensor interfacing: analog (ADC), OneWire and DHT digital sensors
- Threshold-based control with cooldown timers and rule priority
- Relay/actuator control with timed pulses
- Publish/subscribe messaging, topic design and JSON payloads
- Remote reconfiguration of an embedded device
- Browser-based MQTT client over WebSocket, live visualisation and alerts
- External API integration (weather) feeding a control decision
- Cloud data logging over HTTPS
- Separating real vs simulated inputs for an unavailable sensor

## Known limitations

These are observations about the existing implementation; none have been changed.

**Functional**
- **pH is simulated**; there is no pH probe code. Acid/base events are therefore not driven by real water chemistry.
- Report/diagram mismatch: the report, circuit and architecture images describe DHT11, two solenoid valves, a buzzer, ThingSpeak, a Flask API and MySQL. None of these are in the code; the firmware instead uses DHT22, a single shared pump, acid/base pumps, a humidifier, HiveMQ and Google Sheets.
- Cooling and watering share one pump and one relay; cooling takes priority, and watering is not evaluated in a cycle where cooling fired.
- Control actions use blocking `delay()` (0.3–2 s) and a 5 s cycle, so there are no real-time guarantees and MQTT servicing pauses during pulses.
- Season and crop are not used in firmware logic; threshold defaults in firmware (e.g. moisture 1400) differ from the dashboard table (e.g. 2300–3000).
- A failed DHT22 read becomes humidity `0.0`, which can trigger the humidifier. The DS18B20 result is not checked for a disconnected-sensor value.
- Manual commands are accepted without any mode switch and manual flags persist until the next cycle consumes them.
- Rain forecast logic uses only the nearest 3-hour forecast entry and is only sent while a dashboard is open; the firmware does not retain or time out the flag.
- Dashboard history is 10 in-memory points; the CSV is not used by the dashboard.
- Event log timestamps use browser receive time. Event JSON `pH` for dosing events reports the pre-dose simulated value.
- Error handling is limited to retries and serial messages (Wi-Fi 20 attempts, MQTT 3 attempts, Sheets 3 attempts, 5 s timeouts).

**Security**
- The ESP32 calls `setInsecure()` for both its MQTT and Google Sheets connections, so **server certificates are not validated**.
- MQTT credentials and the OpenWeatherMap key live in client-side `script.js`; anyone who can load a deployed dashboard can read them. Use restricted/low-privilege broker credentials and a rate-limited API key, or add a server-side layer.
- No authentication on commands beyond broker credentials; any client with them can actuate pumps.
- Sensor values are sent in the Apps Script URL query string.
- This repository was sanitised to placeholders; keep real credentials in untracked local files.

## Team and academic context

Developed by a team of three for the *Introduction to IoT* course at IIIT Hyderabad (Spring 2025):

- Jainam Modi
- Sahaj Chokshi
- Meet Parekh

The project is a course prototype, not a production system.

## Acknowledgements

Third-party software and services: [Arduino core for ESP32](https://github.com/espressif/arduino-esp32), [PubSubClient](https://github.com/knolleary/pubsubclient), [OneWire](https://github.com/PaulStoffregen/OneWire), [DallasTemperature](https://github.com/milesburton/Arduino-Temperature-Control-Library), [DHT sensor library](https://github.com/adafruit/DHT-sensor-library), [ArduinoJson](https://arduinojson.org/), [MQTT.js](https://github.com/mqttjs/MQTT.js), [Chart.js](https://www.chartjs.org/), [HiveMQ Cloud](https://www.hivemq.com/mqtt-cloud-broker/), [OpenWeatherMap](https://openweathermap.org/), Google Apps Script / Google Sheets, Google Fonts (Inter), and Cirkit Designer (circuit drawing).
