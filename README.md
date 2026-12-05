# Splatted

Zdjęcie → przestrzenne splaty Gaussa → spacer na Meta Quest 2. Aplikacja WebXR działa w Meta Quest Browser. Całe przetwarzanie zdjęcia odbywa się na urządzeniu.

## Uruchomienie

[Otwórz aplikację przez HTTPS](https://raw.githack.com/barury11/Splatted/main/index.html) w przeglądarce gogli. Wybierz **Otwórz zdjęcie**, poczekaj na mapę głębi i naciśnij **Wejdź do VR**. Zapisz zdjęcie wcześniej w folderze Download gogli. Możesz również wejść do gotowej sceny demonstracyjnej. Najlepszy efekt dają szerokie kadry z wyraźnym pierwszym planem i tłem.

Lewy drążek porusza w kierunku spojrzenia, prawy obraca o 30°. Przechylenie głowy i kroki w granicach obszaru gry działają przez śledzenie pozycji gogli. Przycisk A przywraca punkt startowy. Na komputerze przeciągnij podgląd i użyj WASD lub strzałek. Przycisk „Widok początkowy” resetuje kamerę.

## Hosting i test lokalny

Repozytorium jest gotową stroną statyczną. Możesz też wybrać w GitHub **Settings → Pages → Deploy from a branch → main / (root)**, a potem otworzyć https://barury11.github.io/Splatted/. Do testu na komputerze uruchom w katalogu projektu `python -m http.server 8000 --bind 127.0.0.1` i otwórz http://localhost:8000. Na Quest przez USB z włączonym debugowaniem uruchom dodatkowo `adb reverse tcp:8000 tcp:8000` i otwórz http://localhost:8000 w goglach. Zwykły HTTP po adresie LAN nie udostępnia sesji WebXR.

## Jak powstaje scena

Podgląd szacuje głębię z położenia pikseli i koloru. Osobny worker pobiera Transformers.js oraz kwantyzowany Depth Anything V2 Small (około 27 MB samych wag), po czym zastępuje przybliżenie głębią względną oszacowaną ze zdjęcia. Model wymaga internetu przy pierwszym użyciu. Jeśli pobranie lub inferencja zawiedzie, aplikacja pokaże przyczynę i zachowa podgląd. Skala w metrach jest umowna.

Każda próbka RGB i głębi trafia do przestrzeni 3D przez odwrotną projekcję perspektywiczną. Renderer WebGL2 rzutuje kowariancję każdego splatu na elipsę osobno dla każdego oka i składa półprzezroczyste próbki w kolejności od najdalszej. W pobliżu krawędzi głębi aplikacja przedłuża kolor dalszej powierzchni, aby zmniejszyć szczeliny podczas wychylania. Jedno ujęcie rejestruje widoczne powierzchnie. Przy dużych obrotach lub spacerze za obiekt mogą być widoczne ubytki i rozciągnięcia. Demonstracja ma analitycznie wyznaczoną głębię.

Model i implementacja inferencji: [Depth Anything V2 Small ONNX](https://huggingface.co/onnx-community/depth-anything-v2-small), [Transformers.js](https://github.com/huggingface/transformers.js).
