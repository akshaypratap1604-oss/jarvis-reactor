// Mock Jarvis API function
export async function sendToJarvis(text) {
  // TODO: Replace with real AI/API call
  return new Promise((resolve) => {
    setTimeout(() => {
      const responses = [
        "Samajh gaya, Akshay. Main turant kaam shuru karta hoon.",
        "Bilkul, yeh kaam main kar dunga. Kuch aur chahiye?",
        "Online hoon aur tayyar hoon. Batao kya karna hai?",
        "System check complete. Sab kuch optimal hai.",
        "Processing... Done. Agla order dein.",
      ];
      const randomResponse = responses[Math.floor(Math.random() * responses.length)];
      resolve(randomResponse);
    }, 600);
  });
}
