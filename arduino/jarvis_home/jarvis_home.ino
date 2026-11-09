/*
 * Jarvis home control on an Arduino Nano: LED (light) + fan through a 1-channel relay module.
 * Laptop talks to the Nano over the USB cable (9600 baud, CH340).
 *
 *   D8  -> 220 ohm -> LED (+), LED (-) -> GND           = "light"  (active HIGH)
 *   D5  -> relay module IN                              = "fan"    (relay board, active LOW by default)
 *          relay VCC -> Nano 5V, relay GND -> GND
 *          9V battery (+) -> switch -> relay COM, relay NO -> motor (+), motor (-) -> GND, 1N4007 across the motor
 *
 * Jarvis sends one line per command:
 *   LIGHT_ON  LIGHT_OFF  FAN_ON  FAN_OFF  ALL_ON  ALL_OFF  STATUS
 *   FAN_SPEED_<0-100>   (a relay is only on/off: 0 = off, anything above 0 = on)
 * Short forms also work: "light on", "fan off", "led on", "motor on".
 * The Arduino answers "OK <command>" (STATUS answers "LIGHT=1 FAN=0") and prints "READY" after a reset.
 *
 * Opening the COM port resets the Nano. The last light/fan state is kept in EEPROM and restored after
 * every reset, so "light on" followed by "fan on" leaves both on. After unplugging, the last state comes back too.
 *
 * If the fan runs when it should be off, set RELAY_ACTIVE_LOW to false.
 * Optional: set USE_BLUETOOTH to 1 and wire an HC-05 (TXD -> D10, RXD -> D11 via a 1k/2k divider) to go wireless.
 */
#include <EEPROM.h>

#define USE_BLUETOOTH 0

#if USE_BLUETOOTH
#include <SoftwareSerial.h>
SoftwareSerial bt(10, 11);  // RX = D10 (HC-05 TXD), TX = D11 (HC-05 RXD)
#endif

const int LIGHT_PIN = 8;
const int FAN_PIN = 5;              // relay module IN
const bool LIGHT_ACTIVE_LOW = false; // plain LED
const bool RELAY_ACTIVE_LOW = true;  // most blue relay boards switch ON when IN is LOW

const int EE_MAGIC_ADDR = 0;
const int EE_STATE_ADDR = 1;
const byte EE_MAGIC = 0x4A;          // 'J'

bool lightOn = false;
bool fanOn = false;

void applyOutputs() {
  digitalWrite(LIGHT_PIN, (lightOn == LIGHT_ACTIVE_LOW) ? LOW : HIGH);
  digitalWrite(FAN_PIN, (fanOn == RELAY_ACTIVE_LOW) ? LOW : HIGH);
}

void loadState() {
  if (EEPROM.read(EE_MAGIC_ADDR) != EE_MAGIC) return;  // first boot: everything OFF
  byte s = EEPROM.read(EE_STATE_ADDR);
  lightOn = s & 1;
  fanOn = s & 2;
}

void saveState() {
  EEPROM.update(EE_MAGIC_ADDR, EE_MAGIC);
  EEPROM.update(EE_STATE_ADDR, (lightOn ? 1 : 0) | (fanOn ? 2 : 0));  // update() writes only when changed
}

// Returns the reply, or "" when the line is not a known command.
String handle(String cmd) {
  cmd.trim();
  cmd.toUpperCase();
  cmd.replace(' ', '_');
  if (cmd.startsWith("LED_")) cmd = "LIGHT_" + cmd.substring(4);
  if (cmd.startsWith("MOTOR_")) cmd = "FAN_" + cmd.substring(6);

  if (cmd == "LIGHT_ON") lightOn = true;
  else if (cmd == "LIGHT_OFF") lightOn = false;
  else if (cmd == "FAN_ON") fanOn = true;
  else if (cmd == "FAN_OFF") fanOn = false;
  else if (cmd == "ALL_ON") { lightOn = true; fanOn = true; }
  else if (cmd == "ALL_OFF") { lightOn = false; fanOn = false; }
  else if (cmd.startsWith("FAN_SPEED_")) fanOn = cmd.substring(10).toInt() > 0;
  else if (cmd == "STATUS") return String("LIGHT=") + (lightOn ? 1 : 0) + " FAN=" + (fanOn ? 1 : 0);
  else return "";
  applyOutputs();
  saveState();
  return "OK " + cmd;
}

void setup() {
  loadState();
  // Write the level before the pin becomes an output, so the relay does not click at boot.
  digitalWrite(FAN_PIN, (fanOn == RELAY_ACTIVE_LOW) ? LOW : HIGH);
  digitalWrite(LIGHT_PIN, (lightOn == LIGHT_ACTIVE_LOW) ? LOW : HIGH);
  pinMode(FAN_PIN, OUTPUT);
  pinMode(LIGHT_PIN, OUTPUT);
  Serial.begin(9600);
  Serial.setTimeout(200);
  Serial.println("READY");
#if USE_BLUETOOTH
  bt.begin(9600);
  bt.setTimeout(200);
#endif
}

void loop() {
  if (Serial.available()) {
    String reply = handle(Serial.readStringUntil('\n'));
    if (reply.length()) Serial.println(reply);
  }
#if USE_BLUETOOTH
  if (bt.available()) {
    String reply = handle(bt.readStringUntil('\n'));
    if (reply.length()) bt.println(reply);
  }
#endif
}
