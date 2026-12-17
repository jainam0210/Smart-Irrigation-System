// MQTT connection settings
const options = {
  clean: true,
  connectTimeout: 4000,
  clientId: 'web_dashboard_' + Math.random().toString(16).substr(2, 8),
  username: 'YOUR_MQTT_USERNAME',
  password: 'YOUR_MQTT_PASSWORD',
};

const host = 'wss://YOUR_MQTT_BROKER:8884/mqtt';
const client = mqtt.connect(host, options);

let sensorHistory = {
  moisture: [],
  temperature: [],
  humidity: [],
  light: [],
  ph: [],
  labels: []
};
let chart;
const MAX_HISTORY_POINTS = 10;

// Crop and season specific thresholds
const thresholds = {
  summer: {
    wheat: { moisture: 2500, temperature: 28, humidity: 45, light: 3000, phLow: 6.5, phHigh: 7.5 },
    corn: { moisture: 2700, temperature: 32, humidity: 50, light: 3000, phLow: 6.0, phHigh: 7.0 },
    rice: { moisture: 2900, temperature: 30, humidity: 60, light: 3000, phLow: 6.0, phHigh: 7.0 },
    sugarcane: { moisture: 2800, temperature: 33, humidity: 65, light: 3000, phLow: 6.5, phHigh: 7.5 },
    cotton: { moisture: 2600, temperature: 35, humidity: 40, light: 3000, phLow: 6.0, phHigh: 7.5 }
  },
  monsoon: {
    wheat: { moisture: 2300, temperature: 26, humidity: 60, light: 3000, phLow: 6.5, phHigh: 7.5 },
    corn: { moisture: 2500, temperature: 29, humidity: 65, light: 3000, phLow: 6.0, phHigh: 7.0 },
    rice: { moisture: 2800, temperature: 28, humidity: 75, light: 3000, phLow: 6.0, phHigh: 7.0 },
    sugarcane: { moisture: 2600, temperature: 30, humidity: 70, light: 3000, phLow: 6.5, phHigh: 7.5 },
    cotton: { moisture: 2400, temperature: 31, humidity: 55, light: 3000, phLow: 6.0, phHigh: 7.5 }
  },
  winter: {
    wheat: { moisture: 2600, temperature: 22, humidity: 50, light: 3000, phLow: 6.5, phHigh: 7.5 },
    corn: { moisture: 2800, temperature: 24, humidity: 45, light: 3000, phLow: 6.0, phHigh: 7.0 },
    rice: { moisture: 3000, temperature: 26, humidity: 55, light: 3000, phLow: 6.0, phHigh: 7.0 },
    sugarcane: { moisture: 2700, temperature: 27, humidity: 60, light: 3000, phLow: 6.5, phHigh: 7.5 },
    cotton: { moisture: 2650, temperature: 25, humidity: 35, light: 3000, phLow: 6.0, phHigh: 7.5 }
  },
  autumn: {
    wheat: { moisture: 2500, temperature: 25, humidity: 55, light: 3000, phLow: 6.5, phHigh: 7.5 },
    corn: { moisture: 2700, temperature: 28, humidity: 50, light: 3000, phLow: 6.0, phHigh: 7.0 },
    rice: { moisture: 2900, temperature: 27, humidity: 60, light: 3000, phLow: 6.0, phHigh: 7.0 },
    sugarcane: { moisture: 2650, temperature: 29, humidity: 65, light: 3000, phLow: 6.5, phHigh: 7.5 },
    cotton: { moisture: 2550, temperature: 30, humidity: 45, light: 3000, phLow: 6.0, phHigh: 7.5 }
  }
};

// Weather API settings
const OPENWEATHER_API_KEY = "YOUR_OPENWEATHER_API_KEY"; // Replace with your API key
const CITY_NAME = "Hyderabad"; // Replace with your city name
let rainExpected = false;
let lastWeatherCheck = 0;
const WEATHER_CHECK_INTERVAL = 3600000; // Check weather every hour (3600000 ms)

// Add humidifier status tracking
let humidifierStatus = 'off';

// Initialize the chart when the DOM is fully loaded
document.addEventListener('DOMContentLoaded', () => {
  initializeChart();
  updateThresholds();
  // Initialize pH status
  updatePHStatus('idle');
  // Add weather initialization
  getWeatherForecast();
  // Initialize connection status
  updateConnectionStatus('connecting', 'Connecting...');
});

// MQTT client events - COMBINED connect handler
client.on('connect', () => {
  console.log('Connected to HiveMQ WebSocket');
  updateConnectionStatus('connected', 'Connected to MQTT broker');
  reconnectAttempts = 0; // Reset reconnect attempts on successful connection

  // Subscribe to all relevant topics
  client.subscribe('esp32/smart-irrigation/data');
  client.subscribe('esp32/status');
  client.subscribe('esp32/events');
  client.subscribe('esp32/status/ph');
  client.subscribe('esp32/config/status');
  client.subscribe('esp32/weather/status');
  client.subscribe('esp32/status/humid');

  // Request initial status from ESP32 (optional, if ESP32 supports it)
  // setTimeout(() => {
  //   client.publish('esp32/request', 'initial');
  //   console.log('Requested initial data from ESP32');
  // }, 1000);
});

// COMBINED message handler
client.on('message', (topic, message) => {
  console.log(`Received message on topic: ${topic}, message: ${message.toString()}`);

  // Handle sensor data
  if (topic === 'esp32/smart-irrigation/data') {
    try {
      const data = JSON.parse(message.toString());
      console.log('Received data:', data);

      // Check if we need fresh weather data
      checkWeatherRefresh();

      // Update the UI with the received data
      updateSensorValues(data);

      // Check for alerts (modified to include weather considerations)
      checkAlerts(data);

      // Update history and chart
      updateHistory(data);

    } catch (e) {
      console.error('Invalid JSON received on data topic:', e, message.toString());
      showNotification('Error processing sensor data', true);
    }
    return; // Exit after handling data topic
  }

  // Handle pH status updates
  if (topic === 'esp32/status/ph') {
    const status = message.toString();
    console.log('pH status update:', status);
    updatePHStatus(status);
    return; // Exit after handling pH status topic
  }

  // Handle config status updates
  if (topic === 'esp32/config/status') {
    console.log('Config status update:', message.toString());
    // Show confirmation notification when ESP32 acknowledges settings
    showNotification(`ESP32 confirmed: ${message.toString()}`);
    return; // Exit after handling config status topic
  }

  // Handle events
  if (topic === 'esp32/events') {
    try {
      console.log('Event:', message.toString());
      const eventData = JSON.parse(message.toString());
      handleEventMessage(eventData);
    } catch (e) {
      console.error('Invalid JSON received on event topic:', e, message.toString());
      showNotification('Error processing event data', true);
    }
    return; // Exit after handling events topic
  }

  // Handle general status updates (e.g., "ESP32 connected")
  if (topic === 'esp32/status') {
    console.log('Device status:', message.toString());
    // Optionally update a general status area if needed
    return; // Exit after handling general status topic
  }

  // Handle weather status updates FROM ESP32 (confirmation)
  if (topic === 'esp32/weather/status') {
    console.log('Weather status update from ESP32:', message.toString());
    // Could potentially update UI based on ESP32 confirmation if needed
    return; // Exit after handling weather status topic
  }

  // Handle humidifier status updates
  if (topic === 'esp32/status/humid') {
    const status = message.toString();
    console.log('Humidifier status update:', status);
    humidifierStatus = status; // Update global status variable
    updateHumidifierStatus(status);
    return; // Exit after handling humidifier status topic
  }

  // If the topic doesn't match any known handlers
  console.warn(`Unhandled MQTT topic: ${topic}`);
});


// Add more detailed error handling
client.on('error', err => {
  console.error('MQTT Connection error:', err);
  updateConnectionStatus('disconnected', `Connection error`); // Simplified message
  showNotification(`MQTT Connection error: ${err.message}`, true);
});

// Handle connection failure
client.on('offline', () => {
  console.log('MQTT Client went offline');
  updateConnectionStatus('disconnected', 'Client offline');
});

// Add reconnection logic
let reconnectAttempts = 0;
const maxReconnectAttempts = 5;

client.on('close', () => {
  console.log('MQTT Connection closed');
  if (reconnectAttempts < maxReconnectAttempts) {
    reconnectAttempts++;
    updateConnectionStatus('connecting', `Reconnecting (${reconnectAttempts}/${maxReconnectAttempts})...`);
    showNotification(`Connection lost. Reconnecting (${reconnectAttempts}/${maxReconnectAttempts})...`, true);
    // MQTT.js built-in reconnect logic handles the actual reconnection attempts
  } else {
    updateConnectionStatus('disconnected', 'Reconnect failed');
    showNotification('Maximum reconnection attempts reached. Please check connection or reload.', true);
  }
});

// Update connection status indicator
function updateConnectionStatus(status, message) {
  const indicator = document.getElementById('status-indicator');
  const text = document.getElementById('status-text');
  const reconnectBtn = document.getElementById('reconnect-btn'); // Assuming button exists

  if (indicator) indicator.className = 'status-dot ' + status;
  if (text) text.textContent = message;

  // Show/hide reconnect button (optional, if you add one)
  // if (reconnectBtn) {
  //   reconnectBtn.style.display = (status === 'disconnected' || status === 'connecting') ? 'inline-block' : 'none';
  // }
}

// Handle event messages from ESP32
function handleEventMessage(eventData) {
  const eventType = eventData.event;

  // Handle humidifier events
  if (eventType === 'humid_on') {
    showNotification(`Humidifier activated. Target: ${eventData.target}% humidity`);
  } else if (eventType === 'humid_off') {
    showNotification(`Humidifier turned off. Was active for ${eventData.duration/1000} seconds`);
  }

  // Add the event to the activity log
  addEventToLog(eventData);
}

// Add event to activity log (assuming #events-container exists)
function addEventToLog(eventData) {
  const eventsContainer = document.getElementById('events-container');
  if (!eventsContainer) {
      console.warn("Events container not found, cannot add log entry.");
      return;
  }

  const eventType = eventData.event;
  const now = new Date();
  const timeString = `${now.getHours().toString().padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

  const eventElement = document.createElement('div');
  eventElement.className = 'event';

  // Determine event icon and message based on event type
  let eventIcon = '📝'; // Default icon
  let eventMessage = `Event: ${eventType}`; // Default message

  switch(eventType) {
    case 'watering':
      eventIcon = '💧';
      eventMessage = `Watering for ${eventData.duration/1000} seconds`;
      break;
    case 'cooling':
      eventIcon = '❄️';
      eventMessage = `Cooling for ${eventData.duration/1000} seconds`;
      break;
    case 'ph_acid':
      eventIcon = '🧪';
      eventMessage = `Adding acid to lower pH (pH: ${eventData.pH})`; // Added pH value
      break;
    case 'ph_base':
      eventIcon = '🧪';
      eventMessage = `Adding base to raise pH (pH: ${eventData.pH})`; // Added pH value
      break;
    case 'humid_on':
      eventIcon = '💨';
      eventMessage = `Humidifier activated. Target: ${eventData.target}%`;
      break;
    case 'humid_off':
      eventIcon = '💨';
      eventMessage = `Humidifier deactivated after ${eventData.duration/1000} seconds`;
      break;
    // Add cases for other potential events if needed
  }

  eventElement.innerHTML = `
    <div class="event-icon">${eventIcon}</div>
    <div class="event-info">
      <span class="event-message">${eventMessage}</span>
      <span class="event-time">${timeString}</span>
    </div>
  `;

  // Insert at the beginning
  eventsContainer.insertBefore(eventElement, eventsContainer.firstChild);

  // Limit to 10 events (optional)
  if (eventsContainer.children.length > 10) {
    eventsContainer.removeChild(eventsContainer.lastChild);
  }
}


// Send command to ESP32
function sendCommand(command) {
  // If it's a watering command and rain is expected, show a warning first
  if (command === 'water' && rainExpected) {
    if (!confirm('Rain is expected in the next 24 hours. Do you still want to water?')) {
      console.log('Watering canceled due to rain forecast');
      showNotification('Watering canceled - Rain expected soon', false);
      return;
    }
  }

  if (!client.connected) {
      showNotification('Cannot send command - MQTT not connected', true);
      console.error('Cannot send command - MQTT not connected');
      return;
  }

  client.publish('esp32/control', command);
  console.log('Sent command:', command);

  // Show notification based on command
  let notificationMessage = `Command '${command}' sent.`;
  if (command === 'humid') {
    // Notification for humidifier toggle is handled in toggleHumidifier
    notificationMessage = null; // Don't show generic notification for humid toggle
  } else if (command === 'water') {
    notificationMessage = 'Manual watering activated.';
  } else if (command === 'cool') {
    notificationMessage = 'Manual cooling activated.';
  }

  if (notificationMessage) {
      showNotification(notificationMessage);
  }

  // Show temporary feedback for the button
  const buttons = {
    'water': document.querySelector('.water-btn'),
    'cool': document.querySelector('.cool-btn'),
    'humid': document.getElementById('humidifier-btn') // Use ID for humidifier button
  };

  const btn = buttons[command];
  if (btn) {
    const originalText = btn.innerHTML;
    btn.innerHTML = 'Sending...';
    btn.disabled = true;

    setTimeout(() => {
      // Check if button still exists before resetting
      const currentBtn = document.getElementById(btn.id) || document.querySelector(`.${btn.className.split(' ')[1]}`); // Re-find button
      if (currentBtn) {
          currentBtn.innerHTML = originalText;
          currentBtn.disabled = false;
      }
    }, 2000);
  } else {
      console.warn(`Button for command '${command}' not found.`);
  }
}


// pH Adjustment function - COMBINED version
function adjustPH(type) {
  if (!client.connected) {
      showNotification('Cannot adjust pH - MQTT not connected', true);
      console.error('Cannot adjust pH - MQTT not connected');
      return;
  }

  client.publish('esp32/control', type);
  console.log('Sent pH adjustment command:', type);

  // Show feedback for the button
  const buttons = {
    'acid': document.querySelector('.acid-btn'),
    'base': document.querySelector('.base-btn')
  };

  const btn = buttons[type];
  if (btn) {
    const originalText = btn.innerHTML;

    btn.innerHTML = 'Sending...';
    btn.disabled = true;

    // Update status immediately for better UX
    updatePHStatus(type === 'acid' ? 'adding_acid' : 'adding_base');

    setTimeout(() => {
      // Check if button still exists
      const currentBtn = document.querySelector(type === 'acid' ? '.acid-btn' : '.base-btn');
      if (currentBtn) {
          currentBtn.innerHTML = originalText;
          currentBtn.disabled = false;
      }
    }, 2000); // Keep timeout for feedback
  } else {
      console.warn(`Button for pH adjustment '${type}' not found.`);
  }

  showNotification(`Adding ${type} to adjust pH...`);
}


// Update function to add pH thresholds
// Update the updateThresholds function to provide better visual feedback
function updateThresholds() {
  const seasonSelect = document.getElementById('season');
  const cropSelect = document.getElementById('crop');
  const applyBtn = document.querySelector('.apply-settings-btn');

  if (!seasonSelect || !cropSelect || !applyBtn) {
      console.error("Threshold UI elements not found.");
      return;
  }

  const season = seasonSelect.value;
  const crop = cropSelect.value;
  const originalText = applyBtn.innerHTML;

  // Show pending status
  applyBtn.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="20" height="20" class="spinner">
      <path stroke-linecap="round" stroke-linejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0 3.181 3.183a8.25 8.25 0 0 0 13.803-3.7M4.031 9.865a8.25 8.25 0 0 1 13.803-3.7l3.181 3.182m0-4.991v4.99" />
    </svg>
    Updating...
  `;
  applyBtn.disabled = true;

  // Ensure thresholds exist for the selected season and crop
  if (!thresholds[season] || !thresholds[season][crop]) {
      console.error(`Thresholds not defined for season: ${season}, crop: ${crop}`);
      showNotification(`Error: Thresholds not defined for ${crop} in ${season}`, true);
      applyBtn.innerHTML = originalText; // Reset button text
      applyBtn.disabled = false;
      return;
  }

  const newThresholds = thresholds[season][crop];

  // Update UI with new thresholds
  document.getElementById('moisture-threshold').textContent = newThresholds.moisture;
  document.getElementById('temp-threshold').textContent = newThresholds.temperature + '°C';
  document.getElementById('humidity-threshold').textContent = newThresholds.humidity + '%';
  document.getElementById('light-threshold').textContent = newThresholds.light;
  document.getElementById('ph-threshold').textContent = newThresholds.phLow + ' - ' + newThresholds.phHigh;

  // Send thresholds to ESP32 via MQTT
  const configPayload = JSON.stringify({
    moisture: newThresholds.moisture,
    temperature: newThresholds.temperature,
    humidity: newThresholds.humidity,
    light: newThresholds.light,
    phLow: newThresholds.phLow,
    phHigh: newThresholds.phHigh,
    season: season,
    crop: crop
  });

  // Only send if connected
  if (client.connected) {
    client.publish('esp32/config', configPayload);
    console.log('Sent new thresholds to ESP32:', configPayload);

    // Update the UI to show success after a delay (to simulate processing)
    setTimeout(() => {
      applyBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="20" height="20">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
        </svg>
        Settings Applied!
      `;

      // Show notification
      showNotification(`Settings updated for ${crop} in ${season} season`);

      // Reset button after 2 seconds
      setTimeout(() => {
        // Check if button still exists
        const currentBtn = document.querySelector('.apply-settings-btn');
        if (currentBtn) {
            currentBtn.innerHTML = originalText;
            currentBtn.disabled = false;
        }
      }, 2000);
    }, 1000); // Simulate delay
  } else {
    // Show error state
    applyBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="20" height="20">
        <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
      </svg>
      Connection Error
    `;

    console.error('Cannot send thresholds - MQTT not connected');
    showNotification('Failed to send thresholds - not connected', true);

    // Reset button after 2 seconds
    setTimeout(() => {
      // Check if button still exists
      const currentBtn = document.querySelector('.apply-settings-btn');
      if (currentBtn) {
          currentBtn.innerHTML = originalText;
          currentBtn.disabled = false;
      }
    }, 2000);
  }
}


// Function to update pH status indicator
function updatePHStatus(status) {
  const statusDot = document.getElementById('ph-status-dot');
  const statusText = document.getElementById('ph-status-text');

  if (!statusDot || !statusText) {
      console.warn("pH status elements not found.");
      return;
  }

  // Remove all current status classes
  statusDot.classList.remove('idle', 'adding_acid', 'adding_base', 'cooldown');

  // Add the correct class and update text
  switch (status) {
    case 'idle':
      statusDot.classList.add('idle');
      statusText.textContent = 'Ready';
      break;
    case 'adding_acid':
      statusDot.classList.add('adding_acid');
      statusText.textContent = 'Adding Acid...';
      break;
    case 'adding_base':
      statusDot.classList.add('adding_base');
      statusText.textContent = 'Adding Base...';
      break;
    case 'cooldown':
      statusDot.classList.add('cooldown');
      statusText.textContent = 'Cooldown...';
      break;
    default:
      console.warn(`Unknown pH status received: ${status}`);
      statusDot.classList.add('idle'); // Default to idle
      statusText.textContent = 'Unknown';
  }
}


// Function to update humidifier UI
function updateHumidifierStatus(status) {
  const statusDot = document.getElementById('humid-status-dot');
  const statusText = document.getElementById('humid-status-text');
  const humidBtn = document.getElementById('humidifier-btn');

  if (!statusDot || !statusText) {
      console.warn("Humidifier status elements not found.");
      return;
  }

  // Remove all existing status classes from dot
  statusDot.className = 'status-dot'; // Reset classes

  // Update button text and class based on status
  if (humidBtn) {
    if (status === 'on') {
      humidBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" />
        </svg>
        Turn Off
      `;
      humidBtn.classList.add('active'); // Use 'active' class for styling 'on' state
      humidBtn.classList.remove('humid-active'); // Remove animation class if present
    } else {
      humidBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 3v2.25m6.364.386-1.591 1.591M21 12h-2.25m-.386 6.364-1.591-1.591M12 18.75V21m-4.773-4.227-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 1 1-7.5 0 3.75 3.75 0 0 1 7.5 0Z" />
        </svg>
        Turn On
      `;
      humidBtn.classList.remove('active');
      humidBtn.classList.remove('humid-active'); // Remove animation class
    }
  }

  // Add appropriate class for status indicator dot and text
  if (status === 'on') {
    statusDot.classList.add('humid-on');
    statusText.textContent = 'Running';
    if (humidBtn) humidBtn.classList.add('humid-active'); // Add animation class
  }
  else if (status === 'off') {
    statusDot.classList.add('humid-off');
    statusText.textContent = 'Off';
    if (humidBtn) humidBtn.classList.remove('humid-active');
  }
  else if (status === 'cooldown') {
    statusDot.classList.add('humid-cooldown');
    statusText.textContent = 'Cooldown';
    if (humidBtn) humidBtn.classList.remove('humid-active');
  } else {
      console.warn(`Unknown humidifier status: ${status}`);
      statusDot.classList.add('humid-off'); // Default to off
      statusText.textContent = 'Unknown';
      if (humidBtn) humidBtn.classList.remove('humid-active');
  }
}


// Function to check for alerts based on sensor data
function checkAlerts(data) {
  const seasonSelect = document.getElementById('season');
  const cropSelect = document.getElementById('crop');
  const alertsContainer = document.getElementById('alerts-container');

  if (!seasonSelect || !cropSelect || !alertsContainer) {
      console.error("Cannot check alerts - UI elements missing.");
      return;
  }

  const season = seasonSelect.value;
  const crop = cropSelect.value;

  // Ensure thresholds exist
  if (!thresholds[season] || !thresholds[season][crop]) {
      console.error(`Thresholds not defined for season: ${season}, crop: ${crop}`);
      return;
  }
  const currentThresholds = thresholds[season][crop];

  // Clear existing alerts
  alertsContainer.innerHTML = '';

  // Helper function to create alert elements
  const createAlert = (message, isCritical = false) => {
      const alert = document.createElement('div');
      alert.className = `alert ${isCritical ? 'critical' : ''}`;
      alert.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z" />
        </svg>
        <span>${message}</span>
      `;
      alertsContainer.appendChild(alert);
  };

  // Check for humidity issues
  if (data.humidity < currentThresholds.humidity) {
    createAlert(`Low humidity detected (${data.humidity.toFixed(1)}%)! Consider turning on the humidifier.`);
  }

  // Check for soil moisture issues
  if (data.moisture > currentThresholds.moisture) {
    if (data.ldr > currentThresholds.light) {
      // Dry soil, but too bright
      createAlert(`Dry soil detected (${data.moisture}) but it's too bright - watering paused.`);
    } else if (rainExpected) {
      // Dry soil, but rain expected
      createAlert(`Dry soil detected (${data.moisture}) but rain expected - watering paused.`);
    } else {
      // Dry soil, conditions okay for watering
      createAlert(`Critical soil moisture level (${data.moisture})! Soil too dry - watering scheduled.`, true);
    }
  }

  // Check for high temperature alert
  // Using a slightly higher threshold for "extreme" alert
  if (data.temperature > currentThresholds.temperature + 5) {
    createAlert(`Extremely high soil temperature detected (${data.temperature.toFixed(1)}°C)! Cooling recommended.`, true);
  } else if (data.temperature > currentThresholds.temperature) {
    createAlert(`High soil temperature detected (${data.temperature.toFixed(1)}°C). Cooling may be needed.`);
  }

  // Add pH alerts
  if (data.ph < currentThresholds.phLow) {
    createAlert(`Water pH is too acidic (${data.ph.toFixed(1)})! Base being added to neutralize.`);
  } else if (data.ph > currentThresholds.phHigh) {
    createAlert(`Water pH is too alkaline (${data.ph.toFixed(1)})! Acid being added to neutralize.`);
  }

  // If no alerts, show a confirmation message (optional)
  if (alertsContainer.children.length === 0) {
      const noAlert = document.createElement('div');
      noAlert.className = 'alert no-alerts'; // Add a class for styling
      noAlert.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="20" height="20">
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
        </svg>
        <span>All systems nominal. No alerts.</span>
      `;
      // Style .no-alerts in CSS (e.g., green border/background)
      alertsContainer.appendChild(noAlert);
  }
}


// Update sensor values on the dashboard
function updateSensorValues(data) {
  const seasonSelect = document.getElementById('season');
  const cropSelect = document.getElementById('crop');

  if (!seasonSelect || !cropSelect) {
      console.error("Cannot update sensor values - Season/Crop select missing.");
      return;
  }

  const season = seasonSelect.value;
  const crop = cropSelect.value;

  // Ensure thresholds exist
  if (!thresholds[season] || !thresholds[season][crop]) {
      console.error(`Thresholds not defined for season: ${season}, crop: ${crop}`);
      return;
  }
  const currentThresholds = thresholds[season][crop];

  // Helper function to update a sensor card
  const updateCard = (id, value, unit, gaugeValue, statusText, statusColor) => {
      const valueElement = document.getElementById(id);
      const gaugeElement = document.getElementById(`${id}-gauge`);
      const statusElement = document.getElementById(`${id}-status`);

      if (valueElement) valueElement.textContent = value + (unit ? ` ${unit}` : '');
      if (gaugeElement) gaugeElement.style.width = `${gaugeValue}%`;
      if (statusElement) {
          statusElement.textContent = statusText;
          statusElement.style.color = statusColor;
          // Also update the value color
          if (valueElement) valueElement.style.color = statusColor;
      }
  };

  // --- Update Moisture ---
  const moistureValue = data.moisture;
  // Invert percentage for gauge (higher value = drier = lower gauge fill)
  const moisturePercent = Math.max(0, Math.min(100, (moistureValue / 4095) * 100));
  const moistureGaugeValue = 100 - moisturePercent;
  let moistureStatus, moistureColor;
  if (moistureValue > currentThresholds.moisture) {
      moistureStatus = 'Low - Watering needed';
      moistureColor = 'var(--danger-color)'; // Use CSS variable
  } else {
      moistureStatus = 'Optimal';
      moistureColor = 'var(--success-color)'; // Use CSS variable
  }
  updateCard('moisture', moistureValue, '', moistureGaugeValue, moistureStatus, moistureColor);

  // --- Update Temperature ---
  const tempValue = data.temperature;
  const tempPercent = Math.max(0, Math.min(100, (tempValue / 50) * 100)); // Assuming 0-50 range
  let tempStatus, tempColor;
  if (tempValue > currentThresholds.temperature) {
      tempStatus = 'High - Cooling needed';
      tempColor = 'var(--danger-color)';
  } else {
      tempStatus = 'Optimal';
      tempColor = 'var(--success-color)';
  }
  updateCard('temperature', tempValue.toFixed(1), '°C', tempPercent, tempStatus, tempColor);

  // --- Update Humidity ---
  const humidityValue = data.humidity;
  const humidityPercent = Math.max(0, Math.min(100, humidityValue));
  let humidityStatus, humidityColor;
  if (humidityValue < currentThresholds.humidity) {
      humidityStatus = 'Low - Use humidifier';
      humidityColor = 'var(--danger-color)';
  } else {
      humidityStatus = 'Optimal';
      humidityColor = 'var(--success-color)';
  }
  updateCard('humidity', humidityValue.toFixed(1), '%', humidityPercent, humidityStatus, humidityColor);

  // --- Update Light ---
  const lightValue = data.ldr;
  const lightPercent = Math.max(0, Math.min(100, (lightValue / 4095) * 100));
  let lightStatus, lightColor;
  if (lightValue > currentThresholds.light) {
      lightStatus = 'Bright - Daytime';
      lightColor = 'var(--warning-color)'; // Use CSS variable
  } else {
      lightStatus = 'Dark - Nighttime';
      lightColor = 'var(--text-muted)'; // Use CSS variable
  }
  updateCard('light', lightValue, '', lightPercent, lightStatus, lightColor);

  // --- Update pH ---
  const phValue = data.ph;
  // Adjust gauge for 4-10 range (span of 6)
  const phPercent = Math.max(0, Math.min(100, ((phValue - 4) / 6) * 100));
  let phStatus, phColor;
  if (phValue < currentThresholds.phLow) {
      phStatus = 'Acidic - Adding base';
      phColor = 'var(--danger-color)';
  } else if (phValue > currentThresholds.phHigh) {
      phStatus = 'Alkaline - Adding acid';
      phColor = 'var(--danger-color)';
  } else {
      phStatus = 'Optimal';
      phColor = 'var(--success-color)';
  }
  updateCard('ph', phValue.toFixed(1), '', phPercent, phStatus, phColor);

  // --- Update Humidifier Status (if included in data) ---
  // This ensures the status shown in the sensor card matches the control card
  // if (data.humidifier) {
  //   updateHumidifierStatus(data.humidifier);
  // }
}


// Function to initialize charts
function initializeChart() {
  const chartContainer = document.querySelector('.chart-container');
  if (!chartContainer) {
      console.error("Chart container not found.");
      return;
  }

  // Clear previous charts if any
  chartContainer.innerHTML = '';

  // Define chart IDs and titles
  const chartConfigs = [
      { id: 'moisture-chart', title: 'Soil Moisture', options: createChartOptions('Moisture Level (0-4095)', true) },
      { id: 'temperature-chart', title: 'Temperature', options: createChartOptions('Temperature (°C)') },
      { id: 'humidity-chart', title: 'Humidity', options: createChartOptions('Humidity (%)') },
      { id: 'light-chart', title: 'Light Level', options: createChartOptions('Light Level (0-4095)') },
      { id: 'ph-chart', title: 'Water pH', options: createChartOptions('pH (4-10)') }
  ];

  chart = {}; // Reset chart object

  chartConfigs.forEach(config => {
      const canvas = document.createElement('canvas');
      canvas.id = config.id;
      chartContainer.appendChild(canvas);

      const ctx = canvas.getContext('2d');
      if (ctx) {
          chart[config.title.toLowerCase().replace(' ', '')] = new Chart(ctx, { // Store chart instance
              type: 'line',
              data: {
                  labels: [],
                  datasets: [{
                      label: config.title,
                      data: [],
                      borderColor: getChartColor(config.title), // Function to get color based on title
                      backgroundColor: getChartColor(config.title, 0.1), // Lighter background
                      borderWidth: 2,
                      tension: 0.4,
                      pointRadius: 3,
                      fill: true // Optional: fill area under line
                  }]
              },
              options: config.options
          });
      } else {
          console.error(`Failed to get context for chart: ${config.id}`);
      }
  });
}

// Helper function to get chart colors
function getChartColor(title, opacity = 1) {
    const colors = {
        'Soil Moisture': `rgba(52, 152, 219, ${opacity})`, // Blue
        'Temperature': `rgba(231, 76, 60, ${opacity})`,   // Red
        'Humidity': `rgba(155, 89, 182, ${opacity})`,  // Purple
        'Light Level': `rgba(243, 156, 18, ${opacity})`, // Orange
        'Water pH': `rgba(22, 160, 133, ${opacity})`   // Green
    };
    return colors[title] || `rgba(50, 50, 50, ${opacity})`; // Default gray
}


function createChartOptions(yAxisTitle, reversed = false) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: false // Keep legend off for simplicity
      },
      title: {
        display: true,
        text: yAxisTitle,
        font: {
          size: 14, // Slightly smaller title
          weight: 'normal'
        },
        padding: {
          bottom: 10
        },
        color: 'var(--text-muted)' // Use CSS variable for color
      }
    },
    scales: {
      x: {
        grid: {
          display: false
        },
        ticks: {
          maxRotation: 0,
          color: 'var(--text-muted)', // Use CSS variable
          font: { size: 10 } // Smaller ticks
        }
      },
      y: {
        reverse: reversed,
        grid: {
          color: 'var(--border-color)' // Use CSS variable
        },
        // Set appropriate min/max based on the chart type
        min: function(context) {
          const label = context.chart.options.plugins.title.text;
          if (label.includes('Moisture')) return 0;
          if (label.includes('Temperature')) return 0;
          if (label.includes('Humidity')) return 0;
          if (label.includes('Light')) return 0;
          if (label.includes('pH')) return 4; // pH starts at 4
          return 0;
        },
        max: function(context) {
          const label = context.chart.options.plugins.title.text;
          if (label.includes('Moisture')) return 4095;
          if (label.includes('Temperature')) return 50;
          if (label.includes('Humidity')) return 100;
          if (label.includes('Light')) return 4095;
          if (label.includes('pH')) return 10; // pH ends at 10
          return 100;
        },
        // beginAtZero: true, // Removed, min/max handles this
        ticks: {
          padding: 10,
          color: 'var(--text-muted)', // Use CSS variable
          font: { size: 10 } // Smaller ticks
        }
      }
    },
    elements: {
        line: {
            tension: 0.3 // Slightly less curve
        },
        point: {
            radius: 2, // Smaller points
            hoverRadius: 4
        }
    }
  };
}


// Update the history data and charts
function updateHistory(data) {
  const now = new Date();
  const timeLabel = now.getHours().toString().padStart(2, '0') + ":" +
                    now.getMinutes().toString().padStart(2, '0');

  // Add new data points
  sensorHistory.labels.push(timeLabel);
  sensorHistory.moisture.push(data.moisture);
  sensorHistory.temperature.push(data.temperature);
  sensorHistory.humidity.push(data.humidity);
  sensorHistory.light.push(data.ldr);
  sensorHistory.ph.push(data.ph);

  // Limit the number of points
  if (sensorHistory.labels.length > MAX_HISTORY_POINTS) {
    sensorHistory.labels.shift();
    sensorHistory.moisture.shift();
    sensorHistory.temperature.shift();
    sensorHistory.humidity.shift();
    sensorHistory.light.shift();
    sensorHistory.ph.shift();
  }

  // Update all charts if they exist
  const updateChartData = (chartInstance, dataArray) => {
      if (chartInstance) {
          chartInstance.data.labels = sensorHistory.labels;
          chartInstance.data.datasets[0].data = dataArray;
          chartInstance.update('none'); // Use 'none' for no animation
      } else {
          // console.warn(`Chart instance for ${chartInstance?.config?.options?.plugins?.title?.text} not found.`);
      }
  };

  updateChartData(chart.soilmoisture, sensorHistory.moisture);
  updateChartData(chart.temperature, sensorHistory.temperature);
  updateChartData(chart.humidity, sensorHistory.humidity);
  updateChartData(chart.lightlevel, sensorHistory.light);
  updateChartData(chart.waterph, sensorHistory.ph);
}


// Show notification
function showNotification(message, isError = false) {
  const notification = document.getElementById('notification');
  const notificationMsg = document.getElementById('notification-message');

  if (!notification || !notificationMsg) {
      console.warn("Notification elements not found. Message:", message);
      return;
  }

  notificationMsg.textContent = message;

  // Add/remove error class
  if (isError) {
    notification.classList.add('error');
  } else {
    notification.classList.remove('error');
  }

  // Show notification
  notification.classList.add('show');

  // Hide after 3 seconds using a timeout
  // Clear previous timeout if exists to prevent glitches
  if (notification.hideTimeout) {
      clearTimeout(notification.hideTimeout);
  }
  notification.hideTimeout = setTimeout(() => {
    notification.classList.remove('show');
    notification.hideTimeout = null; // Clear the timeout reference
  }, 3000);
}


// Function to get weather forecast
async function getWeatherForecast() {
  updateWeatherStatus('checking', 'Checking forecast...');
  const weatherContainer = document.getElementById('current-weather');
  if (weatherContainer) {
      weatherContainer.innerHTML = '<div class="weather-loading">Loading weather data...</div>'; // Show loading state
  }

  try {
    // Add timestamp to prevent caching issues
    const apiUrl = `https://api.openweathermap.org/data/2.5/forecast?q=${CITY_NAME}&appid=${OPENWEATHER_API_KEY}&units=metric&_=${Date.now()}`;
    const response = await fetch(apiUrl);

    if (!response.ok) {
      // Handle specific HTTP errors
      let errorMsg = `Weather API error: ${response.status}`;
      if (response.status === 401) {
          errorMsg = "Weather API Key invalid or expired.";
      } else if (response.status === 404) {
          errorMsg = `City not found: ${CITY_NAME}.`;
      } else if (response.status === 429) {
          errorMsg = "Weather API rate limit exceeded.";
      }
      throw new Error(errorMsg);
    }

    const data = await response.json();

    // Check if data structure is valid
    if (!data || !data.list || data.list.length === 0 || !data.city) {
        throw new Error("Invalid weather data received from API.");
    }

    // Process weather data and check if rain is expected in next 24 hours
    processWeatherData(data);

    // Update last check time
    lastWeatherCheck = Date.now();
    showNotification('Weather forecast updated successfully'); // Success notification

  } catch (error) {
    console.error('Error fetching weather data:', error);
    if (weatherContainer) {
      weatherContainer.innerHTML = `
        <div class="weather-error">
          Failed to load weather: ${error.message}
          <button onclick="window.refreshWeather()" class="refresh-weather-btn" style="margin-top: 10px;">Try Again</button>
        </div>
      `;
    }
    updateWeatherStatus('error', 'Weather data unavailable'); // Use 'error' status
    showNotification(`Failed to fetch weather: ${error.message}`, true);
  }
}


// Process weather forecast data
function processWeatherData(data) {
  // Get current weather from first forecast entry
  const currentForecast = data.list[0];
  const location = data.city.name;
  const description = currentForecast.weather[0].description;
  const icon = currentForecast.weather[0].icon;
  const temp = Math.round(currentForecast.main.temp);
  const humidity = Math.round(currentForecast.main.humidity);
  const windSpeed = Math.round(currentForecast.wind.speed * 3.6); // Convert m/s to km/h
  const rainChance = Math.round((currentForecast.pop || 0) * 100); // Probability of precipitation, default to 0

  // Configure rain threshold
  const RAIN_THRESHOLD_PERCENT = 70; // 70% threshold for rain

  // Check if current forecast has high chance of rain
  rainExpected = rainChance >= RAIN_THRESHOLD_PERCENT;

  console.log(`Current rain chance: ${rainChance}% (threshold: ${RAIN_THRESHOLD_PERCENT}%)`);
  console.log(`Rain expected: ${rainExpected}`);

  // Update UI with weather data
  const currentWeatherContainer = document.getElementById('current-weather');
  if (currentWeatherContainer) {
    currentWeatherContainer.innerHTML = `
      <img class="weather-icon" src="https://openweathermap.org/img/wn/${icon}@2x.png" alt="${description}">
      <div class="weather-details">
        <div class="weather-location">${location}</div>
        <div class="weather-description">${description}</div>
        <div class="weather-main">${temp}°C</div>
        <div class="weather-data">
          <div class="weather-data-item">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="18" height="18">
              <path stroke-linecap="round" stroke-linejoin="round" d="M2.25 15a4.5 4.5 0 0 0 4.5 4.5H18a3.75 3.75 0 0 0 1.332-7.257 3 3 0 0 0-3.758-3.848 5.25 5.25 0 0 0-10.233 2.33A4.502 4.502 0 0 0 2.25 15Z" />
            </svg>
            ${humidity}% humidity
          </div>
          <div class="weather-data-item">
            <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="18" height="18">
              <path stroke-linecap="round" stroke-linejoin="round" d="M6 12 3.269 3.125A59.769 59.769 0 0 1 21.485 12 59.768 59.768 0 0 1 3.27 20.875L5.999 12Zm0 0h7.5" />
            </svg>
            ${windSpeed} km/h
          </div>
        </div>
        <div class="weather-rain-chance ${rainChance >= RAIN_THRESHOLD_PERCENT ? 'high' : ''}">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor" width="18" height="18">
            <path stroke-linecap="round" stroke-linejoin="round" d="M2.25 15a4.5 4.5 0 0 0 4.5 4.5H18a3.75 3.75 0 0 0 1.332-7.257 3 3 0 0 0-3.758-3.848 5.25 5.25 0 0 0-10.233 2.33A4.502 4.502 0 0 0 2.25 15Z" />
          </svg>
          ${rainChance}% chance of rain
        </div>
      </div>
    `;
  }

  // Update weather status indicator
  if (rainExpected) {
    updateWeatherStatus('rain-expected', `High chance of rain: Auto-watering paused (>${RAIN_THRESHOLD_PERCENT}%)`);
  } else {
    updateWeatherStatus('no-rain', `Low chance of rain: Auto-watering enabled (<${RAIN_THRESHOLD_PERCENT}%)`);
  }

  // Send weather status to ESP32
  if (client.connected) {
    client.publish('esp32/weather', rainExpected ? 'rain' : 'clear');
    console.log('Sent weather status to ESP32:', rainExpected ? 'rain' : 'clear');
  } else {
      console.warn("Cannot send weather status to ESP32 - MQTT not connected.");
  }
}


// Update the weather status indicator
function updateWeatherStatus(status, message) {
  const statusDot = document.getElementById('weather-status-dot');
  const statusText = document.getElementById('weather-status-text');

  if (statusDot && statusText) {
    // Reset classes first
    statusDot.className = 'status-dot weather-status-dot';
    // Add the new status class
    statusDot.classList.add(status);
    statusText.textContent = message;
  } else {
      console.warn("Weather status elements not found.");
  }
}


// Check if we need to refresh weather data
function checkWeatherRefresh() {
  const currentTime = Date.now();
  if (currentTime - lastWeatherCheck > WEATHER_CHECK_INTERVAL) {
    console.log('Weather data is stale. Refreshing...');
    getWeatherForecast(); // Call the function to refresh
  }
}

// Ensure refreshWeather is globally accessible for button click
window.refreshWeather = function() {
  console.log("Manual weather refresh triggered.");
  getWeatherForecast(); // Call the main weather function
  showNotification('Refreshing weather forecast...'); // Give immediate feedback
};


// Add this function to toggle humidifier state
function toggleHumidifier() {
  console.log('Toggling humidifier'); // Keep console log for debugging
  if (!client.connected) {
      showNotification('Cannot toggle humidifier - MQTT not connected', true);
      console.error('Cannot toggle humidifier - MQTT not connected');
      return;
  }

  // Send command to ESP32
  client.publish('esp32/control', 'humid');

  // Update button appearance to show it's being processed
  const humidBtn = document.getElementById('humidifier-btn');
  if (humidBtn) {
    const originalText = humidBtn.innerHTML; // Store original HTML content
    humidBtn.innerHTML = 'Sending...';
    humidBtn.disabled = true;

    // Re-enable button after 2 seconds
    setTimeout(() => {
      // Check if button still exists before resetting
      const currentBtn = document.getElementById('humidifier-btn');
      if (currentBtn) {
          // Don't reset text here, let updateHumidifierStatus handle it based on actual state
          // currentBtn.innerHTML = originalText;
          currentBtn.disabled = false;
      }
    }, 2000);
  }

  // Show notification based on the *expected* action (actual state confirmed via MQTT)
  showNotification(`Toggling humidifier - sending command...`);
}

// No changes needed for updateHumidifierStatus, it seems correct.
// function updateHumidifierStatus(status) { ... }