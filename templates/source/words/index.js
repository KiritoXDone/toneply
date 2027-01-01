(() => {
  // 独立补词接收 MediaQuery 本身。只为随包器乐提供自拟示例配文。
  return ({ operation, input }) => {
    const { id, title, artist, duration } = input;
    const match = operation === "findLyrics" && (id === undefined || id === "toneply:tide") &&
      title === "潮汐来信" && artist === "Toneply" && duration === 66.5;
    const value = match ? {
      lrc: "[00:00.00]岛屿配文 · 示例\n[00:08.00]海鸥在信封上盖了一枚脚印\n[00:36.00]浪花替它把信送回沙滩\n[01:06.50]",
      translation: "[00:00.00]Island captions · Demo\n[00:08.00]A gull stamps the envelope with a footprint.\n[00:36.00]The surf delivers it back to the sand."
    } : null;
    return { result: { value } };
  };
})()
