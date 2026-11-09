# Jarvis home control (Arduino Nano + relay module + USB)

"Jarvis, light on / fan off" -> laptop -> USB cable -> Arduino Nano -> LED (light) / relay -> fan.

```
 Laptop (Jarvis)  --USB (CH340, COM port)-->  Nano  --D8-->  220 ohm -> LED (light)
                                                    --D5-->  relay module IN -> COM/NO switch the 9V fan
```

## Parts
| Part | Why |
|---|---|
| Arduino Nano (CH340) | the brain, powered from the laptop USB |
| 1-channel 5V relay module (active LOW) | switches the fan |
| DC motor 6-9V (fan) + 1N4007 diode | the fan; the diode protects against motor spikes |
| 9V battery + snap + switch | fan power only (never to the Nano) |
| LED (red, 2V) + 220 ohm | the light |
| USB data cable, jumper wires, breadboard | |

The old transistor (2N2222) and 1k resistor are not used any more.

## Wiring
| From | To |
|---|---|
| Nano 5V | relay VCC |
| Nano GND | relay GND, GND rail |
| Nano D5 | relay IN |
| 9V battery (+) via switch | relay COM |
| relay NO | motor (+) |
| motor (-) | GND rail |
| 9V battery (-) | GND rail |
| 1N4007 | across the motor, stripe on the (+) side |
| Nano D8 | 220 ohm -> LED long leg (+), LED short leg (-) -> GND |
| relay NC | nothing |

## Setup (one time)
1. Upload `jarvis_home/jarvis_home.ino` (Board: Arduino Nano, Processor: ATmega328P).
   If the IDE / arduino-cli upload says `not in sync: resp=0x00`, run avrdude directly at 115200, it syncs after a few tries:
   `avrdude -C <avrdude.conf> -p atmega328p -c arduino -P COM6 -b 115200 -D -U flash:w:jarvis_home.ino.hex:i`
2. `ARDUINO_PORT` in `server/.env` is optional. If it is empty or that port is missing (the Nano often comes back on
   another COM number after a replug), Jarvis picks the USB Arduino (CH340) by itself.
3. Restart Jarvis (`npm run dev`) and test: Telegram or voice "light on", "fan off".

## Commands (9600 baud, one line each)
`LIGHT_ON  LIGHT_OFF  FAN_ON  FAN_OFF  ALL_ON  ALL_OFF  STATUS  FAN_SPEED_<0-100>`
Short forms also work: `light on`, `fan off`, `led on`, `motor on`. The board answers `OK <command>`
(`STATUS` answers `LIGHT=1 FAN=0`) and prints `READY` after every reset.

## How it behaves
- Opening the COM port resets the Nano. Jarvis sends a clean reset pulse, waits for `READY`, then sends the command.
- The light/fan state is saved in EEPROM and restored after every reset, so "light on" then "fan on" leaves both on.
  After unplugging and plugging back, the last state comes back too.
- A relay is only on/off, so `FAN_SPEED_x` means: 0 = off, anything above 0 = on.

## If it does not work
- "No Arduino found on a COM port": the USB cable is out or a charge-only cable. Check Device Manager for "USB-SERIAL CH340".
- Fan on when it should be off: set `RELAY_ACTIVE_LOW` to `false` in the sketch and upload again.
- Relay clicks but the fan does not spin: battery switch off / flat battery, or the motor is on NC instead of NO.
- Arduino IDE Serial Monitor open: close it, it holds the COM port.

## Mains safety (230V light / fan later)
- Mains goes ONLY through the relay's COM and NO screw terminals, never to the Nano.
- Switch off at the wall before wiring, use an insulated box, and ask an electrician if unsure.

## Wireless (optional)
Set `USE_BLUETOOTH` to 1 and wire an HC-05 (TXD -> D10, RXD -> D11 via a 1k/2k divider). Pair it in Windows and set
`ARDUINO_PORT` to its Outgoing COM port.
