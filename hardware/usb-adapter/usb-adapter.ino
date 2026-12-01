/*
 * Smart Restroom — USB adapter for tripod turnstiles (Arduino Nano / Uno / Pro Micro).
 *
 * Reads the "passage completed" signal of up to two turnstiles through
 * optocouplers and reports it to the desktop app over USB serial (115200 baud).
 * Wiring and the on-site checklist: docs/DESKTOP.md.
 *
 * Adapter → PC
 *   HELLO,SR-USB,<fw>,<bootId>   at start and in reply to "?"
 *   PASS,<channel>,<seq>         one completed passage (re-sent every second until ACKed)
 *   BTN,<channel>                operator release button (optional input, never counted)
 *   PING,<queued>                heartbeat every 2 s
 * PC → adapter
 *   ?                            identify
 *   ACK,<seq>                    passage stored on the PC — forget it
 */

#include <EEPROM.h>

// ----------------------------------------------------------------- configure after the site survey
const char *FW = "1.0.0";

const uint8_t PASS_PIN[2] = {2, 3};        // channel 1 = men, channel 2 = women (swappable in the app)
const uint8_t BTN_PIN[2] = {4, 5};         // optional: release button monitoring (leave unconnected if unused)
const bool USE_BTN = false;

const bool PASSAGE_ACTIVE_LOW = true;       // optocoupler pulls the pin to GND while the signal is active
const uint8_t PULSES_PER_PASSAGE = 1;       // some boards give 2–3 pulses per 120° turn
const unsigned long DEBOUNCE_MS = 30;       // signal must be stable this long
const unsigned long MIN_PASSAGE_GAP_MS = 600;  // ignore new passages closer than this
const unsigned long PULSE_WINDOW_MS = 1500; // pulses of one passage must arrive within this window
const uint8_t LED = LED_BUILTIN;
// -----------------------------------------------------------------

struct Pending {
  uint32_t seq;
  uint8_t channel;
  unsigned long lastSent;
  bool used;
};

const uint8_t QUEUE = 48;
Pending queue[QUEUE];
uint32_t nextSeq = 1;
uint32_t bootId;

struct Input {
  bool stable;
  bool lastRaw;
  unsigned long changedAt;
  uint8_t pulses;
  unsigned long firstPulseAt;
  unsigned long lastPassageAt;
};
Input pass[2];
Input btn[2];

String rx;
unsigned long lastPing = 0;
unsigned long ledOffAt = 0;

bool readActive(uint8_t pin) {
  bool level = digitalRead(pin);
  return PASSAGE_ACTIVE_LOW ? !level : level;
}

void hello() {
  Serial.print(F("HELLO,SR-USB,"));
  Serial.print(FW);
  Serial.print(',');
  Serial.println(bootId, HEX);
}

uint8_t queued() {
  uint8_t n = 0;
  for (uint8_t i = 0; i < QUEUE; i++) n += queue[i].used;
  return n;
}

void sendPass(Pending &p) {
  Serial.print(F("PASS,"));
  Serial.print(p.channel);
  Serial.print(',');
  Serial.println(p.seq);
  p.lastSent = millis();
}

void enqueue(uint8_t channel) {
  for (uint8_t i = 0; i < QUEUE; i++) {
    if (!queue[i].used) {
      queue[i] = {nextSeq++, channel, 0, true};
      sendPass(queue[i]);
      return;
    }
  }
  // Queue full (PC program closed for a long time): oldest unconfirmed passage is overwritten.
  uint8_t oldest = 0;
  for (uint8_t i = 1; i < QUEUE; i++) if (queue[i].seq < queue[oldest].seq) oldest = i;
  queue[oldest] = {nextSeq++, channel, 0, true};
  sendPass(queue[oldest]);
}

void ack(uint32_t seq) {
  for (uint8_t i = 0; i < QUEUE; i++) {
    if (queue[i].used && queue[i].seq == seq) queue[i].used = false;
  }
}

/** Debounces one input; returns true on a new active edge. */
bool edge(Input &in, uint8_t pin, unsigned long now) {
  bool raw = readActive(pin);
  if (raw != in.lastRaw) {
    in.lastRaw = raw;
    in.changedAt = now;
  }
  if (now - in.changedAt >= DEBOUNCE_MS && raw != in.stable) {
    in.stable = raw;
    return raw;
  }
  return false;
}

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
  for (uint8_t c = 0; c < 2; c++) {
    pinMode(PASS_PIN[c], INPUT_PULLUP);
    if (USE_BTN) pinMode(BTN_PIN[c], INPUT_PULLUP);
    pass[c].stable = pass[c].lastRaw = readActive(PASS_PIN[c]);
    if (USE_BTN) btn[c].stable = btn[c].lastRaw = readActive(BTN_PIN[c]);
  }
  // Boot counter in EEPROM: every start gets a new id, so "<bootId>-<seq>" never repeats
  // and the PC never mistakes a new passage for an already counted one.
  EEPROM.get(0, bootId);
  if (bootId == 0xFFFFFFFFUL) bootId = 0;
  bootId++;
  EEPROM.put(0, bootId);
  hello();
}

void loop() {
  unsigned long now = millis();

  for (uint8_t c = 0; c < 2; c++) {
    Input &in = pass[c];
    if (in.pulses && now - in.firstPulseAt > PULSE_WINDOW_MS) in.pulses = 0;  // incomplete rotation
    if (edge(in, PASS_PIN[c], now)) {
      if (in.pulses == 0) in.firstPulseAt = now;
      if (++in.pulses >= PULSES_PER_PASSAGE) {
        in.pulses = 0;
        if (now - in.lastPassageAt >= MIN_PASSAGE_GAP_MS) {
          in.lastPassageAt = now;
          enqueue(c + 1);
          digitalWrite(LED, HIGH);
          ledOffAt = now + 120;
        }
      }
    }
    if (USE_BTN && edge(btn[c], BTN_PIN[c], now)) {
      Serial.print(F("BTN,"));
      Serial.println(c + 1);
    }
  }

  // Re-send unconfirmed passages once per second.
  for (uint8_t i = 0; i < QUEUE; i++) {
    if (queue[i].used && now - queue[i].lastSent >= 1000) sendPass(queue[i]);
  }

  if (now - lastPing >= 2000) {
    lastPing = now;
    Serial.print(F("PING,"));
    Serial.println(queued());
  }
  if (ledOffAt && now >= ledOffAt) {
    digitalWrite(LED, LOW);
    ledOffAt = 0;
  }

  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (rx == "?") hello();
      else if (rx.startsWith("ACK,")) ack(strtoul(rx.c_str() + 4, nullptr, 10));
      rx = "";
    } else if (rx.length() < 32) {
      rx += ch;
    }
  }
}
