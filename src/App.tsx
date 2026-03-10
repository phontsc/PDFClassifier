/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useCallback, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { 
  FolderOpen, 
  FileText, 
  Image as ImageIcon, 
  Loader2, 
  ChevronRight, 
  ChevronDown,
  Search,
  AlertCircle,
  CheckCircle2,
  FileSearch
} from 'lucide-react';
import { cn } from './lib/utils';

// Set up PDF.js worker
pdfjsLib.GlobalWorkerOptions.workerSrc = `//cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsLib.version}/pdf.worker.min.mjs`;

interface PDFFile {
  name: string;
  path: string;
  type: 'text' | 'image' | 'unknown';
  status: 'pending' | 'processing' | 'completed' | 'error';
  error?: string;
  handle?: FileSystemFileHandle;
  file?: File;
  hash?: string;
}

// Cache structure: { [hash]: 'text' | 'image' }
const CACHE_KEY = 'pdf_classifier_cache';

export default function App() {
  const [files, setFiles] = useState<PDFFile[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [isClassifying, setIsClassifying] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'text' | 'image'>('all');
  const fileInputRef = useRef<HTMLInputElement>(null);
  const individualFileInputRef = useRef<HTMLInputElement>(null);

  // Helper to get/set cache
  const getCache = (): Record<string, 'text' | 'image'> => {
    try {
      return JSON.parse(localStorage.getItem(CACHE_KEY) || '{}');
    } catch {
      return {};
    }
  };

  const setCacheItem = (hash: string, type: 'text' | 'image') => {
    const cache = getCache();
    cache[hash] = type;
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  };

  // Compute SHA-256 hash of a file
  const computeHash = async (file: File): Promise<string> => {
    const buffer = await file.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  };

  const scanDirectory = async (directoryHandle: FileSystemDirectoryHandle, currentPath = '') => {
    const pdfFiles: PDFFile[] = [];
    
    // @ts-ignore - values() is part of the File System Access API
    for await (const entry of (directoryHandle as any).values()) {
      const entryPath = currentPath ? `${currentPath}/${entry.name}` : entry.name;
      
      if (entry.kind === 'file' && entry.name.toLowerCase().endsWith('.pdf')) {
        pdfFiles.push({
          name: entry.name,
          path: entryPath,
          type: 'unknown',
          status: 'pending',
          handle: entry as FileSystemFileHandle
        });
      } else if (entry.kind === 'directory') {
        const subFiles = await scanDirectory(entry as FileSystemDirectoryHandle, entryPath);
        pdfFiles.push(...subFiles);
      }
    }
    return pdfFiles;
  };

  const handleSelectFolder = async () => {
    // Check if showDirectoryPicker is supported
    if ('showDirectoryPicker' in window) {
      try {
        // @ts-ignore
        const directoryHandle = await window.showDirectoryPicker();
        setIsScanning(true);
        setFiles([]);
        const foundFiles = await scanDirectory(directoryHandle);
        setFiles(foundFiles);
        setIsScanning(false);
      } catch (err) {
        console.error('Error selecting folder with showDirectoryPicker:', err);
        setIsScanning(false);
      }
    } else {
      // Fallback for browsers that don't support showDirectoryPicker (or in iframes)
      fileInputRef.current?.click();
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>, isIndividual = false) => {
    const fileList = e.target.files;
    if (!fileList) return;

    setIsScanning(true);
    const pdfFiles: PDFFile[] = [];
    const cache = getCache();

    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (file.name.toLowerCase().endsWith('.pdf')) {
        pdfFiles.push({
          name: file.name,
          path: isIndividual ? file.name : (file.webkitRelativePath || file.name),
          type: 'unknown',
          status: 'pending',
          file: file
        });
      }
    }
    setFiles(prev => isIndividual ? [...prev, ...pdfFiles] : pdfFiles);
    setIsScanning(false);
  };

  const classifyPDF = async (pdfFile: PDFFile) => {
    try {
      setFiles(prev => prev.map(f => f.path === pdfFile.path ? { ...f, status: 'processing' } : f));
      
      const file = pdfFile.file || await pdfFile.handle!.getFile();
      
      // 1. Check Hash Cache first
      const hash = await computeHash(file);
      const cache = getCache();
      
      if (cache[hash]) {
        setFiles(prev => prev.map(f => 
          f.path === pdfFile.path 
            ? { ...f, type: cache[hash], status: 'completed', hash } 
            : f
        ));
        return;
      }

      // 2. Perform Analysis if not in cache
      const arrayBuffer = await file.arrayBuffer();
      const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
      const pdf = await loadingTask.promise;
      
      let hasText = false;
      // Check first few pages to be efficient, or all pages for thoroughness
      // Usually, if a PDF has text, it's on almost every page.
      // We'll check up to 5 pages.
      const pagesToCheck = Math.min(pdf.numPages, 5);
      
      for (let i = 1; i <= pagesToCheck; i++) {
        const page = await pdf.getPage(i);
        const textContent = await page.getTextContent();
        if (textContent.items.length > 0) {
          hasText = true;
          break;
        }
      }

      const finalType = hasText ? 'text' : 'image';
      setCacheItem(hash, finalType);

      setFiles(prev => prev.map(f => 
        f.path === pdfFile.path 
          ? { ...f, type: finalType, status: 'completed', hash } 
          : f
      ));
    } catch (err) {
      console.error(`Error classifying ${pdfFile.name}:`, err);
      setFiles(prev => prev.map(f => 
        f.path === pdfFile.path 
          ? { ...f, status: 'error', error: 'Failed to process' } 
          : f
      ));
    }
  };

  const handleStartClassification = async () => {
    setIsClassifying(true);
    // Process in batches to avoid overwhelming the browser
    const pendingFiles = files.filter(f => f.status === 'pending');
    for (const file of pendingFiles) {
      await classifyPDF(file);
    }
    setIsClassifying(false);
  };

  const filteredFiles = files.filter(f => {
    const matchesSearch = f.name.toLowerCase().includes(searchQuery.toLowerCase()) || 
                         f.path.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesFilter = filter === 'all' || f.type === filter;
    return matchesSearch && matchesFilter;
  });

  const stats = {
    total: files.length,
    text: files.filter(f => f.type === 'text').length,
    image: files.filter(f => f.type === 'image').length,
    pending: files.filter(f => f.status === 'pending' || f.status === 'processing').length,
    error: files.filter(f => f.status === 'error').length
  };

  return (
    <div className="min-h-screen bg-[#F5F5F4] text-[#141414] font-sans selection:bg-[#141414] selection:text-[#F5F5F4]">
      {/* Header */}
      <header className="border-b border-[#141414]/10 bg-white/50 backdrop-blur-md sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-[#141414] rounded-xl flex items-center justify-center text-white">
              <FileSearch size={20} />
            </div>
            <div>
              <h1 className="font-semibold text-lg tracking-tight">PDF Classifier</h1>
              <p className="text-[10px] uppercase tracking-widest opacity-50 font-mono">Layer Analysis Tool</p>
            </div>
          </div>
          
          <div className="flex items-center gap-4">
            <input
              type="file"
              ref={fileInputRef}
              onChange={(e) => handleFileInputChange(e)}
              // @ts-ignore
              webkitdirectory=""
              directory=""
              multiple
              className="hidden"
            />
            <input
              type="file"
              ref={individualFileInputRef}
              onChange={(e) => handleFileInputChange(e, true)}
              accept=".pdf"
              multiple
              className="hidden"
            />
            <button
              onClick={() => individualFileInputRef.current?.click()}
              disabled={isScanning || isClassifying}
              className="flex items-center gap-2 px-4 py-2 bg-white border border-[#141414]/10 rounded-full text-sm font-medium hover:bg-[#F5F5F4] transition-all disabled:opacity-50"
            >
              <FileText size={16} />
              Upload Files
            </button>
            <button
              onClick={handleSelectFolder}
              disabled={isScanning || isClassifying}
              className="flex items-center gap-2 px-4 py-2 bg-white border border-[#141414]/10 rounded-full text-sm font-medium hover:bg-[#F5F5F4] transition-all disabled:opacity-50"
            >
              <FolderOpen size={16} />
              Select Folder
            </button>
            {files.length > 0 && stats.pending > 0 && (
              <button
                onClick={handleStartClassification}
                disabled={isClassifying}
                className="flex items-center gap-2 px-4 py-2 bg-[#141414] text-white rounded-full text-sm font-medium hover:bg-[#141414]/90 transition-all disabled:opacity-50"
              >
                {isClassifying ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
                {isClassifying ? 'Classifying...' : 'Start Classification'}
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-6 py-8">
        {/* Stats Grid */}
        <div className="mb-8 p-4 bg-emerald-50 border border-emerald-100 rounded-2xl flex items-center gap-4">
          <div className="w-10 h-10 rounded-full bg-emerald-500/10 flex items-center justify-center text-emerald-600">
            <CheckCircle2 size={20} />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-emerald-900">Privacy Guaranteed</h3>
            <p className="text-xs text-emerald-700 opacity-80">
              Files are processed locally in your browser. No data is uploaded to any server. 
              We use file hashes to cache results locally on your device for faster repeated scans.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-6 mb-8">
          {[
            { label: 'Total Files', value: stats.total, icon: FileText, color: 'text-blue-600' },
            { label: 'Text Based', value: stats.text, icon: FileText, color: 'text-emerald-600' },
            { label: 'Image Only', value: stats.image, icon: ImageIcon, color: 'text-orange-600' },
            { label: 'Pending/Errors', value: stats.pending + stats.error, icon: AlertCircle, color: 'text-rose-600' },
          ].map((stat, i) => (
            <div key={i} className="bg-white p-6 rounded-2xl border border-[#141414]/5 shadow-sm">
              <div className="flex items-center justify-between mb-2">
                <stat.icon size={20} className={stat.color} />
                <span className="text-2xl font-semibold">{stat.value}</span>
              </div>
              <p className="text-xs font-medium uppercase tracking-wider opacity-40">{stat.label}</p>
            </div>
          ))}
        </div>

        {/* Controls */}
        <div className="flex flex-col md:flex-row gap-4 mb-6">
          <div className="relative flex-1">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 opacity-30" size={18} />
            <input
              type="text"
              placeholder="Search files or paths..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-12 pr-4 py-3 bg-white border border-[#141414]/10 rounded-2xl focus:outline-none focus:ring-2 focus:ring-[#141414]/5 transition-all"
            />
          </div>
          <div className="flex bg-white p-1 rounded-2xl border border-[#141414]/10">
            {(['all', 'text', 'image'] as const).map((t) => (
              <button
                key={t}
                onClick={() => setFilter(t)}
                className={cn(
                  "px-6 py-2 rounded-xl text-sm font-medium transition-all capitalize",
                  filter === t ? "bg-[#141414] text-white" : "hover:bg-[#F5F5F4] opacity-60"
                )}
              >
                {t}
              </button>
            ))}
          </div>
        </div>

        {/* File List */}
        <div className="bg-white rounded-3xl border border-[#141414]/10 overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#141414]/5 bg-[#F5F5F4]/50">
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40">Status</th>
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40">File Name</th>
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40">Path</th>
                  <th className="px-6 py-4 text-[10px] font-bold uppercase tracking-widest opacity-40">Classification</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#141414]/5">
                {filteredFiles.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-20 text-center opacity-40">
                      <div className="flex flex-col items-center gap-3">
                        <FileSearch size={48} strokeWidth={1} />
                        <p className="text-sm font-medium">No PDF files found. Select a folder to start.</p>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredFiles.map((file) => (
                    <tr key={file.path} className="group hover:bg-[#F5F5F4]/50 transition-colors">
                      <td className="px-6 py-4">
                        {file.status === 'processing' ? (
                          <Loader2 size={18} className="animate-spin text-blue-500" />
                        ) : file.status === 'completed' ? (
                          <CheckCircle2 size={18} className="text-emerald-500" />
                        ) : file.status === 'error' ? (
                          <AlertCircle size={18} className="text-rose-500" />
                        ) : (
                          <div className="w-[18px] h-[18px] rounded-full border-2 border-[#141414]/10" />
                        )}
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <FileText size={18} className="opacity-40" />
                          <span className="text-sm font-medium">{file.name}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span className="text-xs font-mono opacity-40 truncate max-w-xs block">
                          {file.path}
                        </span>
                      </td>
                      <td className="px-6 py-4">
                        {file.type === 'text' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold uppercase tracking-wider border border-emerald-100">
                            <FileText size={10} />
                            Text Based
                          </span>
                        ) : file.type === 'image' ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-orange-50 text-orange-700 text-[10px] font-bold uppercase tracking-wider border border-orange-100">
                            <ImageIcon size={10} />
                            Image Only
                          </span>
                        ) : (
                          <span className="text-[10px] font-bold uppercase tracking-widest opacity-20">
                            Unclassified
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </main>

      {/* Footer */}
      <footer className="max-w-7xl mx-auto px-6 py-12 border-t border-[#141414]/5">
        <div className="flex flex-col md:flex-row justify-between items-center gap-6">
          <p className="text-xs opacity-40 font-medium">
            &copy; 2024 PDF Classifier. Built with precision for document analysis.
          </p>
          <div className="flex items-center gap-6">
            <a href="#" className="text-xs font-medium opacity-40 hover:opacity-100 transition-opacity">Documentation</a>
            <a href="#" className="text-xs font-medium opacity-40 hover:opacity-100 transition-opacity">Privacy</a>
            <a href="#" className="text-xs font-medium opacity-40 hover:opacity-100 transition-opacity">Terms</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
