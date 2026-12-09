
export function DownloadIntro() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <div className="border bg-background/50 px-2 py-1 text-xs font-medium tracking-widest uppercase">
          {"Free downloads"}
        </div>
      </div>
      <h1 className="text-5xl font-bold italic md:text-6xl">{"Take the tracks with you"}</h1>
      <p className="max-w-3xl text-lg">{"Every track here is free to download in WAV or MP3. Play them out, put them in your sets, or just keep them offline."}</p>
    </div>
  );
}
