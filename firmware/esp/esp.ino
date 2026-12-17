#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <DHT.h>
#include <ArduinoJson.h>

// ---- WiFi Credentials ----
const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// ---- HiveMQ Cloud Credentials ----
const char* mqtt_server = "YOUR_MQTT_BROKER";
const int mqtt_port = 8883;
const char* mqtt_user = "YOUR_MQTT_USERNAME";
const char* mqtt_pass = "YOUR_MQTT_PASSWORD";

// ---- Google Sheets Configuration ----
const char* googleScriptUrl = "YOUR_GOOGLE_APPS_SCRIPT_URL";
unsigned long lastGoogleSheetsTime = 0;
const unsigned long googleSheetsInterval = 60000; // Log every minute

// ---- Sensor Pins ----
#define MOISTURE_PIN 34    // Soil moisture sensor
#define DS18B20_PIN 32     // Temperature sensor
#define DHT_PIN 23         // Humidity sensor
#define LDR_PIN 35         // Light sensor

#define DHTTYPE DHT22      // DHT sensor type
DHT dht(DHT_PIN, DHTTYPE);
OneWire oneWire(DS18B20_PIN);
DallasTemperature ds18b20(&oneWire);

// ---- Relay Pins ----
#define RELAY_PUMP_PIN 26    // Shared water pump for watering & cooling
#define RELAY_ACID_PIN 27    // Acid pump for pH adjustment
#define RELAY_BASE_PIN 25    // Base pump for pH adjustment
#define RELAY_HUMID_PIN 14   // NEW: Humidifier control relay

// ---- MQTT Setup ----
WiFiClientSecure net;
PubSubClient client(net);

// ---- Timing Variables ----
unsigned long lastCoolingTime = 0;
unsigned long lastWateringTime = 0;
unsigned long lastPublishTime = 0;
unsigned long lastPHAdjustmentTime = 0;
unsigned long phAdjustmentStartTime = 0;
unsigned long lastHumidTime = 0;       // NEW: Last humidifier activation time
unsigned long humidStartTime = 0;      // NEW: When humidifier started running

// ---- Cooldown Periods ----
const unsigned long coolingCooldown = 60000;      // 60 seconds between cooling cycles
const unsigned long wateringCooldown = 60000;     // 60 seconds between watering cycles
const unsigned long publishInterval = 5000;       // 5 seconds between MQTT updates
const unsigned long phAdjustmentCooldown = 30000; // 30 seconds between pH adjustments
const unsigned long phAdjustmentDuration = 1000;  // 1 second for pH adjustment
const unsigned long humidCooldown = 300000;       // NEW: 5 minutes between humidity cycles
const unsigned long humidRuntime = 60000;         // NEW: Run humidifier for 1 minute

// ---- Control Flags ----
bool manualWater = false;
bool manualCool = false;
bool manualAcid = false;
bool manualBase = false;
bool manualHumid = false;                // NEW: Manual humidifier control flag
bool isAdjustingPH = false;
bool isHumidRunning = false;             // NEW: Humidifier running status
bool rainExpected = false;               // Weather forecast flag

// ---- Default Thresholds ----
int moistureThreshold = 1400;
float temperatureThreshold = 30.0;
float humidityThreshold = 40.0;
int lightThreshold = 3000;
float phLowThreshold = 6.5;
float phHighThreshold = 7.5;

String currentSeason = "summer";
String currentCrop = "wheat";

// ---- pH Simulation Variables ----
float currentPH = 7.0;           // Starting at neutral pH
float phDriftRate = 0.1;         // How much pH can change per reading
float phDriftDirection = 1.0;    // Direction of drift (1 = up, -1 = down)
int phChangeCounter = 0;         // Counter for periodic direction changes

// ---- Setup WiFi Connection ----
void setup_wifi() {
  Serial.println("\n===== WiFi Connection Setup =====");
  Serial.printf("Connecting to %s ", ssid);
  
  WiFi.mode(WIFI_STA);
  WiFi.begin(ssid, password);
  
  int connectionAttempts = 0;
  while (WiFi.status() != WL_CONNECTED && connectionAttempts < 20) {
    delay(500);
    Serial.print(".");
    connectionAttempts++;
  }
  
  if (WiFi.status() == WL_CONNECTED) {
    Serial.println(" connected!");
    Serial.printf("IP address: %s\n", WiFi.localIP().toString().c_str());
  } else {
    Serial.println(" connection failed!");
  }
}

// ---- MQTT Message Callback ----
void mqttCallback(char* topic, byte* message, unsigned int length) {
  String msg = "";
  for (int i = 0; i < length; i++) {
    msg += (char)message[i];
  }
  msg.trim();
  
  String topicStr = String(topic);
  Serial.printf("Received on topic: %s\n", topicStr.c_str());
  Serial.printf("Message: %s\n", msg.c_str());

  // Handle different MQTT topics
  if (topicStr == "esp32/control") {
    // Manual control commands
    if (msg == "water") {
      Serial.println("🔵 Manual watering triggered");
      manualWater = true;
    } 
    else if (msg == "cool") {
      Serial.println("🔵 Manual cooling triggered");
      manualCool = true;
    }
    else if (msg == "acid") {
      Serial.println("🔵 Manual acid addition triggered");
      manualAcid = true;
    }
    else if (msg == "base") {
      Serial.println("🔵 Manual base addition triggered");
      manualBase = true;
    }
    else if (msg == "humid") {
      Serial.println("🔵 Manual humidifier triggered");
      manualHumid = true;
    }
  } 
  // Configuration updates from web dashboard
  else if (topicStr == "esp32/config") {
    DynamicJsonDocument doc(1024);
    DeserializationError error = deserializeJson(doc, msg);
    
    if (error) {
      Serial.printf("❌ Failed to parse JSON: %s\n", error.c_str());
      return;
    }

    // Update thresholds if present in the message
    if (doc.containsKey("moisture")) {
      moistureThreshold = doc["moisture"];
      Serial.printf("✓ New moisture threshold: %d\n", moistureThreshold);
    }
    
    if (doc.containsKey("temperature")) {
      temperatureThreshold = doc["temperature"];
      Serial.printf("✓ New temperature threshold: %.1f°C\n", temperatureThreshold);
    }
    
    if (doc.containsKey("humidity")) {
      humidityThreshold = doc["humidity"];
      Serial.printf("✓ New humidity threshold: %.1f%%\n", humidityThreshold);
    }
    
    if (doc.containsKey("light")) {
      lightThreshold = doc["light"];
      Serial.printf("✓ New light threshold: %d\n", lightThreshold);
    }
    
    if (doc.containsKey("phLow")) {
      phLowThreshold = doc["phLow"];
      Serial.printf("✓ New pH low threshold: %.1f\n", phLowThreshold);
    }
    
    if (doc.containsKey("phHigh")) {
      phHighThreshold = doc["phHigh"];
      Serial.printf("✓ New pH high threshold: %.1f\n", phHighThreshold);
    }
    
    if (doc.containsKey("season")) {
      currentSeason = doc["season"].as<String>();
      Serial.printf("✓ Season changed to: %s\n", currentSeason.c_str());
    }
    
    if (doc.containsKey("crop")) {
      currentCrop = doc["crop"].as<String>();
      Serial.printf("✓ Crop changed to: %s\n", currentCrop.c_str());
    }
    
    // Acknowledge receipt of new configuration
    client.publish("esp32/config/status", "Thresholds updated");
    
    // Log the configuration change to Google Sheets
    logDataToGoogleSheets(
      analogRead(MOISTURE_PIN),
      ds18b20.getTempCByIndex(0),
      dht.readHumidity(),
      analogRead(LDR_PIN),
      currentPH,
      "config_update:" + currentSeason + ":" + currentCrop
    );
  }
  // Weather forecast updates
  else if (topicStr == "esp32/weather") {
    if (msg == "rain") {
      rainExpected = true;
      Serial.println("☔ WEATHER UPDATE: Rain expected in next 24 hours. Automatic watering paused.");
      // Send confirmation back to dashboard
      client.publish("esp32/weather/status", "rain_expected");
    } else if (msg == "clear") {
      rainExpected = false;
      Serial.println("☀️ WEATHER UPDATE: No rain expected. Automatic watering enabled.");
      // Send confirmation back to dashboard
      client.publish("esp32/weather/status", "no_rain");
    }
  }
}

// ---- Reconnect to MQTT ----
void reconnect() {
  int attempts = 0;
  
  // Loop until connected or max attempts reached
  while (!client.connected() && attempts < 3) {
    Serial.print("Connecting to MQTT...");
    
    // Create client ID with random suffix
    String clientId = "ESP32Client-";
    clientId += String(random(0xffff), HEX);
    
    if (client.connect(clientId.c_str(), mqtt_user, mqtt_pass)) {
      Serial.println(" connected!");
      
      // Subscribe to control and config topics
      client.subscribe("esp32/control");
      client.subscribe("esp32/config");
      client.subscribe("esp32/weather");  // Subscribe to weather forecast
      
      // Send a connection notification
      client.publish("esp32/status", "ESP32 connected");
      client.publish("esp32/status/ph", "idle");
      client.publish("esp32/status/humid", isHumidRunning ? "on" : "off"); // NEW: Report humidifier status
    } else {
      Serial.print(" failed, rc=");
      Serial.print(client.state());
      Serial.println(" Retrying in 5 seconds");
      delay(5000);
    }
    
    attempts++;
  }
}

// Function to log data to Google Sheets
void logDataToGoogleSheets(float moisture, float temperature, float humidity, int light, float ph, String event = "") {
  // Only attempt if WiFi is connected
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("❌ Cannot log to Google Sheets: WiFi not connected");
    return;
  }
  
  // Create a secure WiFi client
  WiFiClientSecure client;
  client.setInsecure(); // Skip certificate validation
  
  // Extract the host and path from the Google Script URL
  // URL format: https://script.google.com/macros/s/DEPLOYMENT_ID/exec
  String url = String(googleScriptUrl);
  int hostStart = url.indexOf("//") + 2;
  int pathStart = url.indexOf("/", hostStart);
  String host = url.substring(hostStart, pathStart);
  String path = url.substring(pathStart);
  
  // Build the query string with sensor data
  String query = "?moisture=" + String(moisture) +
                "&temperature=" + String(temperature) + 
                "&humidity=" + String(humidity) + 
                "&light=" + String(light) + 
                "&ph=" + String(ph);
  
  // Add event if provided
  if (event != "") {
    query += "&event=" + event;
  }
  
  // Add weather status
  query += "&weather=" + String(rainExpected ? "rain_expected" : "clear");
  
  // Append query to path
  path += query;
  
  Serial.println("📊 Logging data to Google Sheets...");
  Serial.println("Host: " + host);
  Serial.println("Path: " + path);
  
  // Try to connect with retries
  int retryCount = 0;
  while (!client.connect(host.c_str(), 443) && retryCount < 3) {
    Serial.println("Connection failed, retrying...");
    retryCount++;
    delay(1000);
  }
  
  if (retryCount == 3) {
    Serial.println("❌ Failed to connect after 3 attempts");
    return;
  }
  
  // Connect to the server (script.google.com)
  if (client.connected()) {
    // Send HTTP request
    client.print(String("GET ") + path + " HTTP/1.1\r\n" +
                "Host: " + host + "\r\n" +
                "User-Agent: ESP32\r\n" +
                "Connection: close\r\n\r\n");
    
    // Wait for response
    unsigned long timeout = millis();
    while (client.available() == 0) {
      if (millis() - timeout > 5000) {
        Serial.println("❌ Client Timeout!");
        client.stop();
        return;
      }
    }
    
    // Read response
    String response = "";
    while (client.available()) {
      char c = client.read();
      response += c;
    }
    
    // Check if response contains success message
    if (response.indexOf("Success") >= 0) {
      Serial.println("✅ Data logged to Google Sheets successfully");
    } else {
      Serial.println("❌ Failed to log data to Google Sheets");
      Serial.println("Response: " + response);
    }
    
    client.stop();
    
  } else {
    Serial.println("❌ Connection to Google Script failed");
  }
}

// Function to simulate realistic pH changes
float simulateRealisticPH() {
  // Occasionally change drift direction
  phChangeCounter++;
  if (phChangeCounter > random(5, 20)) {
    phChangeCounter = 0;
    phDriftDirection = -phDriftDirection; // Reverse direction
    
    // 30% chance of making a bigger change
    if (random(100) < 30) {
      // Simulate a more dramatic pH change (rain, fertilizer, etc)
      currentPH += phDriftDirection * random(5, 15) / 10.0;
    }
  }
  
  // Small random drift in the current direction
  float drift = phDriftDirection * (random(0, phDriftRate * 100) / 100.0);
  currentPH += drift;
  
  // Keep pH in realistic range (5.0 to 9.5)
  if (currentPH < 5.0) {
    currentPH = 5.0;
    phDriftDirection = 1.0; // Reverse direction if we hit the boundary
  } else if (currentPH > 9.5) {
    currentPH = 9.5;
    phDriftDirection = -1.0; // Reverse direction if we hit the boundary
  }
  
  return currentPH;
}

// NEW: Function to control humidifier
void controlHumidifier(unsigned long currentTime, float humidity, int moisture) {
  // Check if humidifier is currently running
  if (isHumidRunning) {
    // Check if it's time to turn off the humidifier
    if (currentTime - humidStartTime > humidRuntime) {
      digitalWrite(RELAY_HUMID_PIN, HIGH);  // Turn off humidifier
      isHumidRunning = false;
      
      // Publish status update
      client.publish("esp32/status/humid", "off");
      client.publish("esp32/events", "{\"event\":\"humid_off\",\"duration\":" + String(humidRuntime) + "}");
      
      Serial.println("💨 HUMIDITY: Humidifier turned OFF after timer");
    }
  }
  // Check if we should turn on the humidifier
  else if ((humidity < humidityThreshold && currentTime - lastHumidTime > humidCooldown) || manualHumid) {
    digitalWrite(RELAY_HUMID_PIN, LOW);  // Turn on humidifier
    isHumidRunning = true;
    humidStartTime = currentTime;
    lastHumidTime = currentTime;
    manualHumid = false;
    
    // Publish status update
    client.publish("esp32/status/humid", "on");
    client.publish("esp32/events", "{\"event\":\"humid_on\",\"target\":" + String(humidityThreshold) + "}");
    
    Serial.println("💨 HUMIDITY: Low humidity detected → Humidifier turned ON");
    
    // Log humidifier event to Google Sheets
    logDataToGoogleSheets(
      moisture,
      ds18b20.getTempCByIndex(0),
      humidity,
      analogRead(LDR_PIN),
      currentPH,
      "humidifier_on"
    );
  }
}

// ---- Arduino Setup ----
void setup() {
  Serial.begin(115200);
  delay(10);
  
  Serial.println("\n\n====================================");
  Serial.println("   Smart Irrigation System v1.0");
  Serial.println("====================================");
  
  // Initialize sensors
  Serial.println("Initializing sensors...");
  dht.begin();
  ds18b20.begin();
  
  // Set pin modes
  pinMode(MOISTURE_PIN, INPUT);
  pinMode(LDR_PIN, INPUT);
  pinMode(RELAY_PUMP_PIN, OUTPUT);
  pinMode(RELAY_ACID_PIN, OUTPUT);
  pinMode(RELAY_BASE_PIN, OUTPUT);
  pinMode(RELAY_HUMID_PIN, OUTPUT);  // NEW: Humidifier relay pin
  
  // Set relays to OFF (HIGH is OFF for most relay modules)
  digitalWrite(RELAY_PUMP_PIN, HIGH);
  digitalWrite(RELAY_ACID_PIN, HIGH);
  digitalWrite(RELAY_BASE_PIN, HIGH);
  digitalWrite(RELAY_HUMID_PIN, HIGH);  // NEW: Turn off humidifier initially
  
  setup_wifi();
  
  // Configure MQTT
  net.setInsecure();  // Skip certificate validation
  client.setServer(mqtt_server, mqtt_port);
  client.setCallback(mqttCallback);
  
  // Initialize random seed for pH simulation
  randomSeed(analogRead(A0) + millis());
  
  // Initialize pH to a realistic starting value (slightly random)
  currentPH = random(65, 75) / 10.0;  // Between 6.5 and 7.5
  
  Serial.println("Setup complete. Starting main loop.");
  Serial.println("====================================");
  
  // Log initial data to Google Sheets
  ds18b20.requestTemperatures();
  float temp = ds18b20.getTempCByIndex(0);
  float humidity = dht.readHumidity();
  if (isnan(humidity)) humidity = 0.0;
  
  logDataToGoogleSheets(
    analogRead(MOISTURE_PIN),
    temp,
    humidity,
    analogRead(LDR_PIN),
    currentPH,
    "system_start"
  );
}

// ---- Arduino Main Loop ----
void loop() {
  // Check MQTT connection
  if (!client.connected()) {
    reconnect();
  }
  client.loop();
  
  // Current time for timing checks
  unsigned long currentTime = millis();
  
  // Reset pH adjustment flag if duration has passed
  if (isAdjustingPH && (currentTime - phAdjustmentStartTime > phAdjustmentDuration)) {
    isAdjustingPH = false;
    client.publish("esp32/status/ph", "cooldown");
  }
  
  // Only read sensors and publish at the specified interval
  if (currentTime - lastPublishTime >= publishInterval) {
    lastPublishTime = currentTime;
    
    // === Read Sensors ===
    int moisture = analogRead(MOISTURE_PIN);
    int ldr = analogRead(LDR_PIN);
    
    ds18b20.requestTemperatures();
    float temp = ds18b20.getTempCByIndex(0);
    
    float humidity = dht.readHumidity();
    if (isnan(humidity)) {
      humidity = 0.0;
      Serial.println("⚠️ Failed to read DHT sensor!");
    }
    
    // Get simulated pH value with realistic behavior
    float simulatedPH = simulateRealisticPH();
    
    // Print sensor readings
    Serial.println("\n----- Sensor Readings -----");
    Serial.printf("Soil Moisture: %d (Higher = Drier)\n", moisture);
    Serial.printf("Soil Temperature: %.1f°C\n", temp);
    Serial.printf("Air Humidity: %.1f%%\n", humidity);
    Serial.printf("Light Level: %d (Higher = Brighter)\n", ldr);
    Serial.printf("Water pH: %.1f\n", simulatedPH);
    Serial.printf("Weather Forecast: %s\n", rainExpected ? "Rain Expected" : "No Rain Expected");
    Serial.printf("Humidifier Status: %s\n", isHumidRunning ? "Running" : "Off");
    
    // === Publish to MQTT ===
    DynamicJsonDocument doc(256);
    doc["moisture"] = moisture;
    doc["temperature"] = temp;
    doc["humidity"] = humidity;
    doc["ldr"] = ldr;
    doc["ph"] = simulatedPH;
    doc["humidifier"] = isHumidRunning ? "on" : "off";  // NEW: Add humidifier status
    
    char jsonBuffer[256];
    serializeJson(doc, jsonBuffer);
    
    client.publish("esp32/smart-irrigation/data", jsonBuffer);
    Serial.println("Data published to MQTT");
    
    // Log to Google Sheets at the specified interval
    if (currentTime - lastGoogleSheetsTime >= googleSheetsInterval) {
      lastGoogleSheetsTime = currentTime;
      logDataToGoogleSheets(moisture, temp, humidity, ldr, simulatedPH, "regular_reading");
    }
    
    // Publish pH status if not currently adjusting
    if (!isAdjustingPH) {
      if (currentTime - lastPHAdjustmentTime < phAdjustmentCooldown) {
        client.publish("esp32/status/ph", "cooldown");
      } else {
        client.publish("esp32/status/ph", "idle");
      }
    }
    
    // === Decision Logic ===
    // --- Check Temperature for Cooling (HIGH PRIORITY) ---
    // Temperature control takes precedence over light conditions
    if (((temp > temperatureThreshold) && 
        (currentTime - lastCoolingTime > coolingCooldown)) || manualCool) {
      
      Serial.println("🌡️ COOLING: High temperature detected → Cooling pump ON (0.3s)");
      digitalWrite(RELAY_PUMP_PIN, LOW);  // Turn on pump
      delay(300);                         // Run for 0.3 seconds
      digitalWrite(RELAY_PUMP_PIN, HIGH); // Turn off pump
      
      lastCoolingTime = currentTime;
      manualCool = false;
      
      // Publish cooling event
      client.publish("esp32/events", "{\"event\":\"cooling\",\"duration\":300}");
      
      // Log cooling event to Google Sheets
      logDataToGoogleSheets(moisture, temp, humidity, ldr, simulatedPH, "cooling");
    }
    
    // --- Check Moisture & Light for Watering (LOWER PRIORITY) ---
    // Only proceed if we haven't just done cooling
    else if ((moisture > moistureThreshold && !rainExpected && 
        (currentTime - lastWateringTime > wateringCooldown) && 
        (currentTime - lastCoolingTime > 5000)) || manualWater) {
      
      // Check light conditions for regular watering
      if (ldr < lightThreshold || manualWater) {
        Serial.println("💧 WATERING: Soil dry + acceptable conditions → Watering pump ON (2s)");
        digitalWrite(RELAY_PUMP_PIN, LOW);  // Turn on pump
        delay(2000);                        // Run for 2 seconds
        digitalWrite(RELAY_PUMP_PIN, HIGH); // Turn off pump
        
        lastWateringTime = currentTime;
        manualWater = false;
        
        // Publish watering event
        client.publish("esp32/events", "{\"event\":\"watering\",\"duration\":2000}");
        
        // Log watering event to Google Sheets
        logDataToGoogleSheets(moisture, temp, humidity, ldr, simulatedPH, "watering");
      }
      else if (moisture > moistureThreshold && ldr >= lightThreshold) {
        Serial.println("☀️ NOTICE: Soil dry but too bright → Skipping regular watering until darker");
      }
      else if (moisture > moistureThreshold && rainExpected && !manualWater) {
        Serial.println("☔ NOTICE: Soil dry but rain expected → Skipping watering");
      }
    }
    
    // --- Check pH for Adjustment ---
    if (((simulatedPH < phLowThreshold && 
        (currentTime - lastPHAdjustmentTime > phAdjustmentCooldown)) || manualBase) && 
        !manualAcid && !isAdjustingPH) {  // Don't add base if acid was requested or if already adjusting
      
      Serial.println("🧪 pH TOO LOW: Adding base to increase pH");
      digitalWrite(RELAY_BASE_PIN, LOW);  // Turn on base pump
      
      // Set flags for status tracking
      isAdjustingPH = true;
      phAdjustmentStartTime = currentTime;
      
      // Publish status to MQTT
      client.publish("esp32/status/ph", "adding_base");
      
      delay(1000);                        // Run for 1 second
      digitalWrite(RELAY_BASE_PIN, HIGH); // Turn off base pump
      
      lastPHAdjustmentTime = currentTime;
      manualBase = false;
      
      // Simulate pH rising due to base addition
      currentPH += random(5, 15) / 10.0;  // pH rises by 0.5-1.5 units
      currentPH = min(currentPH, 9.5);    // Cap at maximum 9.5
      
      // Publish pH adjustment event
      client.publish("esp32/events", "{\"event\":\"ph_base\",\"pH\":" + String(simulatedPH) + "}");
      
      // Log pH adjustment event to Google Sheets
      logDataToGoogleSheets(moisture, temp, humidity, ldr, simulatedPH, "adding_base");
    } 
    else if (((simulatedPH > phHighThreshold && 
             (currentTime - lastPHAdjustmentTime > phAdjustmentCooldown)) || manualAcid) && 
             !manualBase && !isAdjustingPH) {  // Don't add acid if base was requested or if already adjusting
      
      Serial.println("🧪 pH TOO HIGH: Adding acid to decrease pH");
      digitalWrite(RELAY_ACID_PIN, LOW);  // Turn on acid pump
      
      // Set flags for status tracking
      isAdjustingPH = true;
      phAdjustmentStartTime = currentTime;
      
      // Publish status to MQTT
      client.publish("esp32/status/ph", "adding_acid");
      
      delay(1000);                        // Run for 1 second
      digitalWrite(RELAY_ACID_PIN, HIGH); // Turn off acid pump
      
      lastPHAdjustmentTime = currentTime;
      manualAcid = false;
      
      // Simulate pH dropping due to acid addition
      currentPH -= random(5, 15) / 10.0;  // pH drops by 0.5-1.5 units
      currentPH = max(currentPH, 5.0);    // Cap at minimum 5.0
      
      // Publish pH adjustment event
      client.publish("esp32/events", "{\"event\":\"ph_acid\",\"pH\":" + String(simulatedPH) + "}");
      
      // Log pH adjustment event to Google Sheets
      logDataToGoogleSheets(moisture, temp, humidity, ldr, simulatedPH, "adding_acid");
    } 
    else if (simulatedPH >= phLowThreshold && simulatedPH <= phHighThreshold) {
      Serial.println("✅ pH is optimal");
    }
    
    // --- Check Humidity for Humidifier Control ---
    controlHumidifier(currentTime, humidity, moisture);
  }
  
  // Small delay to avoid excessive CPU usage
  delay(100);
}